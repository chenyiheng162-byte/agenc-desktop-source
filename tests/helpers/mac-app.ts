/**
 * Runs of the app's main process on a Mac, one after the other on one profile and one login keychain: each loads the
 * app's own modules afresh, with stand-ins for Electron (`mac-storage.ts`) and for the wallet program. The wallet
 * program here only does what matters for the key: it makes the wallet's file under the secret it is handed, or tries
 * to open the one that is there.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { macSafeStorage, type MacKeychain } from "./mac-storage.js";

/** The rest of Electron: every name is there, and nothing happens. */
export const anything: unknown = new Proxy(function () {}, {
  get: (_target, name) => (name === Symbol.toPrimitive ? () => "" : name === "then" ? undefined : anything),
  apply: () => anything,
  construct: () => anything as object,
});

/** The `electron` module one run loads. `ready()` is Electron naming the keychain entry, then the app's ready event. */
export function macElectron(userData: string, keychain: MacKeychain) {
  const storage = macSafeStorage(keychain);
  let isReady = false;
  let signal!: () => void;
  const whenReady = new Promise<void>((resolve) => { signal = resolve; });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    name: "AgenC",
    userAgentFallback: "",
    commandLine: { hasSwitch: () => false, appendSwitch() {}, getSwitchValue: () => "" },
    getPath: (name: string) => (name === "userData" ? userData : join(userData, "system", name)),
    getAppPath: () => join(userData, "no-app"),
    getVersion: () => "0.1.39",
    setName() {},
    requestSingleInstanceLock: () => true,
    releaseSingleInstanceLock() {},
    isReady: () => isReady,
    whenReady: () => whenReady,
    quit() {},
    exit() {},
  });
  return {
    module: { app, safeStorage: storage.safeStorage } as Record<string, unknown>,
    safeStorage: storage.safeStorage,
    async ready(): Promise<void> {
      storage.named();
      isReady = true;
      signal();
      await new Promise((resolve) => setImmediate(resolve));
    },
    quit: () => app.emit("will-quit"),
  };
}

/** The wallet program's stand-in, with the vault file as agenc-wallet writes it (vault.ts). */
const WALLET_PROGRAM = String.raw`
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const at = (name) => process.argv[process.argv.indexOf(name) + 1];
if (!["serve", "restore"].includes(process.argv[2]) || at("--network") !== "mainnet") process.exit(2);
const line = await new Promise((resolve) => {
  let text = "";
  process.stdin.on("data", (chunk) => { text += chunk; if (text.includes("\n")) resolve(text.split("\n")[0]); });
});
const { unlockSecret, password } = JSON.parse(line);
const secret = Buffer.from(unlockSecret, "base64");
const file = join(at("--data-dir"), "mainnet", "vault.json");
const say = (word) => { appendFileSync(join(at("--data-dir"), "answers"), word + "\n"); process.exit(1); };
const key = (salt) => scryptSync(secret, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
if (process.argv[2] === "restore") {
  // As backup.ts does it: the password first, then the wallet that is here moves aside, never deleted.
  if (password !== "invented-password") { process.stderr.write("That password does not open this backup.\n"); process.exit(1); }
  if (existsSync(file)) {
    const aside = join(dirname(file), "replaced-" + Date.now());
    mkdirSync(aside);
    renameSync(file, join(aside, "vault.json"));
  }
  make();
  process.stdout.write(JSON.stringify({ ok: true, main: "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid", agents: 2, createdAt: 1797000000000 }) + "\n");
  process.exit(0);
}
function make() {
  const salt = randomBytes(32), nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(salt), nonce);
  cipher.setAAD(Buffer.from("agenc-wallet:check"));
  const sealed = Buffer.concat([cipher.update("agenc-wallet-vault-v1"), cipher.final(), cipher.getAuthTag()]);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ version: 1, kdf: { name: "scrypt", N: 32768, r: 8, p: 1, salt: salt.toString("base64") },
    check: { nonce: nonce.toString("base64"), sealed: sealed.toString("base64") }, keys: {} }), { mode: 0o600 });
}
if (!existsSync(file)) {
  make();
  say("made");
}
const vault = JSON.parse(readFileSync(file, "utf8"));
try {
  const sealed = Buffer.from(vault.check.sealed, "base64");
  const open = createDecipheriv("aes-256-gcm", key(Buffer.from(vault.kdf.salt, "base64")), Buffer.from(vault.check.nonce, "base64"));
  open.setAAD(Buffer.from("agenc-wallet:check"));
  open.setAuthTag(sealed.subarray(-16));
  Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]);
} catch { say("refused"); }
say("opened");
`;

export function newProfile(name = "mac"): string {
  return mkdtempSync(join(tmpdir(), `${name}-`));
}

export interface AppRun {
  readonly host: import("../../src/main/market/marketHost.js").MarketHost;
  /** Electron's storage in this run, as the app reaches it. */
  readonly storage: ReturnType<typeof macElectron>["safeStorage"];
  readonly keystore: typeof import("../../src/main/keystore.js");
  readonly log: string[];
  /** Every entry the app asked macOS for through `security`, by "service/account". */
  readonly asks: string[];
  /** What the person, or the keychain, answers from now on: the entry's password unless said otherwise. */
  answerWith(answer: "the entry" | "refused" | "none" | "another password"): void;
  /** What the wallet program answered so far, over all runs. */
  answers(): string[];
  /** Open Market: what the wallet program answered ("made", "opened", "refused"), or the line Market shows instead. */
  openWallet(): Promise<string>;
  quit(): Promise<void>;
}

/**
 * Start the app on `profile` as index.ts does: Market's host while the files load, then Electron is ready. `early`: with
 * one question to secure storage before that, as 0.1.18 to 0.1.38 asked it with an agent chosen for paid jobs.
 */
export async function startApp(profile: string, keychain: MacKeychain, options: { readonly early?: boolean } = {}): Promise<AppRun> {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  const program = join(profile, "wallet-program.mjs");
  writeFileSync(program, WALLET_PROGRAM);
  mkdirSync(join(profile, "home"), { recursive: true });
  for (const [name, value] of Object.entries({
    HOME: join(profile, "home"), SHELL: "/bin/sh", AGENC_WALLET_SERVICE: program, AGENC_WALLET_NODE: process.execPath,
    // No service manager, and no connection of AgenC's.
    AGENC_MARKET_BACKGROUND: "off", AGENC_MARKET_RPC_URL: "https://127.0.0.1:9",
  })) vi.stubEnv(name, value);
  const electron = macElectron(profile, keychain);
  if (options.early) electron.safeStorage.isEncryptionAvailable();
  const asks: string[] = [];
  let answer = "the entry";
  vi.resetModules();
  vi.doMock("electron", () => ({ net: {}, shell: {}, Notification: class {}, ...electron.module }));
  vi.doMock("../../src/main/macosKeychain.js", () => ({
    macosKeychain: {
      get: () => undefined,
      set: () => { throw new Error("macOS Keychain could not store the provider key safely"); },
      delete: () => {},
      async ask(service: string, account: string): Promise<string | undefined> {
        asks.push(`${service}/${account}`);
        await new Promise((resolve) => setImmediate(resolve));
        if (answer === "refused") throw new Error("macOS Keychain could not read the provider key safely");
        return answer === "none" ? undefined : answer === "another password" ? "YW5vdGhlciBwYXNzd29yZA==" : keychain.entries.get(`${service}/${account}`);
      },
    },
  }));
  const { createMarketHost } = await import("../../src/main/market/marketBoot.js");
  const keystore = await import("../../src/main/keystore.js");
  const log: string[] = [];
  const host = createMarketHost({ agencHome: () => join(profile, "agenc"), onState: () => {}, onEvent: () => {}, log: (line) => log.push(line) });
  await electron.ready();
  const answers = (): string[] => {
    const file = join(profile, "wallet", "answers");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  return {
    host, keystore, log, asks, answers, storage: electron.safeStorage,
    answerWith(next) { answer = next; },
    async openWallet() {
      const before = answers().length;
      await host.ensureStarted();
      return answers()[before] ?? host.state.message ?? host.state.status;
    },
    async quit() {
      electron.quit();
      await host.stop();
    },
  };
}
