import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadOrCreateUnlockSecret,
  MarketSecretsError,
  marketSecretExists,
  newUnlockSecret,
  opensWallet,
  type KeychainLike,
  type MarketSecretsOptions,
  type SecretSealer,
} from "./marketSecrets.js";

/** A stand-in for the OS keychain: reversible only by this object. */
function sealer(available = true): SecretSealer {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(value, "utf8").reverse(),
    decryptString: (value) => Buffer.from(value).reverse().toString("utf8"),
  };
}

const profile = (): string => mkdtempSync(join(tmpdir(), "agenc-market-secret-"));

/** The wallet program's file under `secret`, as its vault.ts writes it. */
function makeWallet(userDataPath: string, secret: Buffer) {
  const salt = randomBytes(32), nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(secret, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }), nonce);
  cipher.setAAD(Buffer.from("agenc-wallet:check"));
  const sealed = Buffer.concat([cipher.update("agenc-wallet-vault-v1"), cipher.final(), cipher.getAuthTag()]).toString("base64");
  const vault = { version: 1, kdf: { name: "scrypt", N: 32_768, r: 8, p: 1, salt: salt.toString("base64") }, check: { nonce: nonce.toString("base64"), sealed }, keys: {} };
  mkdirSync(join(userDataPath, "wallet", "mainnet"), { recursive: true });
  const file = join(userDataPath, "wallet", "mainnet", "vault.json");
  writeFileSync(file, JSON.stringify(vault));
  return { file, vault };
}

describe("the wallet's unlock secret", () => {
  it("is created once, sealed, and read back the same", () => {
    const userDataPath = profile();
    expect(marketSecretExists(userDataPath)).toBe(false);
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    expect(first).toHaveLength(32);
    expect(marketSecretExists(userDataPath)).toBe(true);
    const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    expect(again.equals(first)).toBe(true);

    const file = join(userDataPath, "wallet", "unlock.json");
    const onDisk = readFileSync(file, "utf8");
    expect(onDisk).not.toContain(first.toString("base64"));
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("recognizes an existing vault while storage is locked or the unlock file is missing", () => {
    const userDataPath = profile();
    try {
      const options = { userDataPath, sealer: sealer() };
      const first = loadOrCreateUnlockSecret(options);
      const wallet = makeWallet(userDataPath, first);
      const unlock = join(userDataPath, "wallet", "unlock.json");
      const sealed = readFileSync(unlock);
      const vault = readFileSync(wallet.file);
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false) })).toThrow(MarketSecretsError);
      expect(readFileSync(unlock).equals(sealed)).toBe(true);
      expect(loadOrCreateUnlockSecret(options).equals(first)).toBe(true);
      rmSync(unlock);
      expect(marketSecretExists(userDataPath)).toBe(true);
      expect(() => loadOrCreateUnlockSecret(options)).toThrow(MarketSecretsError);
      expect(existsSync(unlock)).toBe(false);
      expect(readFileSync(wallet.file).equals(vault)).toBe(true);
    } finally { rmSync(userDataPath, { recursive: true, force: true }); }
  });

  it("refuses to create a wallet where nothing can keep a secret", () => {
    expect(() => loadOrCreateUnlockSecret({ userDataPath: profile(), sealer: sealer(false) })).toThrowError(
      MarketSecretsError,
    );
  });

  it("never replaces a secret it cannot read, which would orphan the wallet", () => {
    const userDataPath = profile();
    loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    const before = readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8");
    expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false) })).toThrowError(
      /cannot open the key to your money/,
    );
    expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).toBe(before);
  });

  // Until 0.1.38 each of these read "Unlock your login keychain and try again.", on Linux and with that keychain open too.
  describe("says what stands in the way, that nothing was deleted, and what can be done", () => {
    const kept = "Nothing was deleted, and your balance and agents are still there.";
    const backup = "If you have a backup, you can restore it instead.";
    const line = (options: Partial<MarketSecretsOptions>, userDataPath = profile()): string => {
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(), ...options });
      return "";
    };
    const said = (work: () => unknown): string => { try { work(); } catch (error) { return (error as Error).message; } return "nothing"; };
    afterEach(() => { vi.restoreAllMocks(); });

    it("when it does not open with AgenC's own key", () => {
      const userDataPath = profile();
      line({}, userDataPath);
      const other: SecretSealer = { ...sealer(), decryptString: () => { throw new Error("another key"); } };
      expect(said(() => line({ sealer: other }, userDataPath))).toBe(`AgenC cannot open the key to your money. ${kept} ${backup}`);
      expect(said(() => line({ sealer: { ...sealer(), decryptString: () => "\u0003noise" } }, userDataPath))).toBe(`AgenC cannot open the key to your money. ${kept} ${backup}`);
    });

    it.each([
      ["darwin", `AgenC could not use its own keychain entry, AgenC Safe Storage, so it cannot open the key to your money. ${kept} Quit AgenC, open it again, and allow that entry when macOS asks. ${backup}`],
      ["linux", `AgenC could not use this computer's keyring, so it cannot open the key to your money. ${kept} Unlock the keyring, then quit AgenC and open it the way you did when you set up Market. ${backup}`],
      ["win32", `AgenC could not use this computer's secure storage, so it cannot open the key to your money. ${kept} Quit AgenC and open it again. ${backup}`],
    ] as const)("when secure storage cannot be used on %s", (platform, words) => {
      const userDataPath = profile();
      line({}, userDataPath);
      vi.spyOn(process, "platform", "get").mockReturnValue(platform);
      expect(said(() => line({ sealer: sealer(false) }, userDataPath))).toBe(words);
    });

    it.each([["macos-keychain", "login keychain"], ["linux-keyring", "keyring"]] as const)("when the %s holds it", (keychainKind, name) => {
      const userDataPath = profile();
      const items = new Map<string, string>();
      const keychain: KeychainLike = { get: (s, a) => items.get(`${s}/${a}`), set: (s, a, v) => { items.set(`${s}/${a}`, v); } };
      line({ sealer: sealer(false), keychain, keychainKind }, userDataPath);
      const shut: KeychainLike = { ...keychain, get: () => { throw new Error("locked"); } };
      expect(said(() => line({ keychain: shut, keychainKind }, userDataPath)))
        .toBe(`The key to your money could not be read from your ${name}. ${kept} Unlock your ${name} and try again. ${backup}`);
      items.clear();
      expect(said(() => line({ keychain, keychainKind }, userDataPath)))
        .toBe(`The key to your money is not in your ${name} any more. Your balance and agents are still there. If you have a backup, you can restore it.`);
      expect(items.size).toBe(0);
    });
  });

  // On 0.1.38 all of these counted as "no wallet yet": a new secret took the file's place, and nothing opened the
  // wallet any more.
  it.each([
    ["missing", null], ["empty", ""], ["cut short", '{"sealed":"djEw'], ["without a secret", '{"version":2}'], ["null", "null"],
  ])("never makes a new secret for a wallet whose key file is %s", (_case, body) => {
    const userDataPath = profile();
    const file = join(userDataPath, "wallet", "unlock.json");
    mkdirSync(join(userDataPath, "wallet", "mainnet"), { recursive: true });
    writeFileSync(join(userDataPath, "wallet", "mainnet", "vault.json"), "{}");
    if (body !== null) writeFileSync(file, body);
    expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() })).toThrowError(MarketSecretsError);
    expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() })).toThrowError(
      body === null ? /key to your money is missing/ : /key to your money is damaged/,
    );
    expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(body);
    expect(readdirSync(join(userDataPath, "wallet")).sort()).toEqual(body === null ? ["mainnet"] : ["mainnet", "unlock.json"]);
  });

  it("leaves a key file it may not read alone, wallet or not", () => {
    const userDataPath = profile();
    // A folder in its place cannot be read as a file by anyone, whoever runs this test.
    mkdirSync(join(userDataPath, "wallet", "unlock.json"), { recursive: true });
    expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() })).toThrowError(/could not read the file with the key/);
    expect(readdirSync(join(userDataPath, "wallet"))).toEqual(["unlock.json"]);
  });

  it("keeps a damaged key file beside the new one where no wallet was made yet", () => {
    const userDataPath = profile();
    const file = join(userDataPath, "wallet", "unlock.json");
    mkdirSync(join(userDataPath, "wallet"));
    writeFileSync(file, "");
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(first)).toBe(true);
    const kept = readdirSync(join(userDataPath, "wallet")).filter((name) => name.startsWith("unlock.json.damaged-"));
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(userDataPath, "wallet", kept[0]!), "utf8")).toBe("");
  });

  it("writes a new secret down before a restored wallet needs it, and moves the old file aside, never away", () => {
    const userDataPath = profile();
    const folder = join(userDataPath, "wallet"), file = join(folder, "unlock.json");
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    const before = readFileSync(file, "utf8");
    const dropped = newUnlockSecret({ userDataPath, sealer: sealer() });
    expect(readdirSync(folder).sort()).toEqual(["unlock.json", "unlock.json.new"]);
    dropped.drop();
    expect(readdirSync(folder)).toEqual(["unlock.json"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    const made = newUnlockSecret({ userDataPath, sealer: sealer() });
    expect(made.secret.equals(first)).toBe(false);
    expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(first)).toBe(true);
    made.keep();
    expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(made.secret)).toBe(true);
    const names = readdirSync(folder).sort();
    expect(names).toEqual(["unlock.json", expect.stringMatching(/^unlock\.json\.replaced-\d+$/)]);
    expect(readFileSync(join(folder, names[1]!), "utf8")).toBe(before);
  });

  it("says that a new secret could not be written down before anything is restored with it", () => {
    const userDataPath = profile();
    // A file where the wallet's folder belongs: nothing can be written there, whoever runs this test.
    writeFileSync(join(userDataPath, "wallet"), "");
    const items = new Map<string, string>();
    const keychain: KeychainLike = { get: (s, a) => items.get(`${s}/${a}`), set: (s, a, v) => { items.set(`${s}/${a}`, v); }, delete: (s, a) => { items.delete(`${s}/${a}`); } };
    for (const available of [true, false]) {
      expect(() => newUnlockSecret({ userDataPath, sealer: sealer(available), keychain })).toThrowError(/could not be saved on this computer/);
      expect(items.size).toBe(0);
    }
  });

  it("uses the secret an earlier wallet left in the keychain, and does not write over it", () => {
    const userDataPath = profile();
    const items = new Map<string, string>();
    const keychain: KeychainLike = { get: (s, a) => items.get(`${s}/${a}`), set: (s, a, v) => { items.set(`${s}/${a}`, v); }, delete: (s, a) => { items.delete(`${s}/${a}`); } };
    const first = newUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect([...items.values()]).toEqual([first.secret.toString("base64")]);
    const second = newUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect(second.secret.equals(first.secret)).toBe(true);
    second.drop();
    expect(items.size).toBe(1);
    first.drop();
    expect(items.size).toBe(0);
  });

  // The computer stops after the backup is back and before its secret is in its place, or that last step fails.
  describe("a restore that was cut short", () => {
    const damaged = '{"sealed":"djEw';
    /** The wallet from the backup is here, its secret waits, and the file in use is one that does not open it. */
    function cutShort(inUse: "another wallet's" | "damaged" | "missing", waits: "its own" | "another" | "damaged" = "its own") {
      const userDataPath = profile();
      const folder = join(userDataPath, "wallet"), file = join(folder, "unlock.json");
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
      if (inUse === "damaged") writeFileSync(file, damaged);
      if (inUse === "missing") rmSync(file);
      const made = newUnlockSecret({ userDataPath, sealer: sealer() });
      makeWallet(userDataPath, waits === "another" ? randomBytes(32) : made.secret);
      if (waits === "damaged") writeFileSync(`${file}.new`, damaged);
      return { userDataPath, folder, file, made, before: existsSync(file) ? readFileSync(file, "utf8") : null };
    }
    const names = (folder: string): string[] => readdirSync(folder).filter((name) => name !== "mainnet").sort();

    it.each(["another wallet's", "damaged", "missing"] as const)("is finished at the next start, with the file in use %s", (inUse) => {
      const { userDataPath, folder, file, made, before } = cutShort(inUse);
      const waiting = readFileSync(`${file}.new`, "utf8");
      for (const start of [1, 2]) expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(made.secret), `start ${start}`).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(waiting);
      const aside = names(folder).filter((name) => name !== "unlock.json");
      expect(aside).toEqual(before === null ? [] : [expect.stringMatching(/^unlock\.json\.replaced-\d+$/)]);
      expect(aside.map((name) => readFileSync(join(folder, name), "utf8"))).toEqual(before === null ? [] : [before]);
    });

    it.each([["another", "missing"], ["damaged", "damaged"], ["another", "damaged"]] as const)("changes nothing when what waits is %s and the file in use %s", (waits, inUse) => {
      const { userDataPath, folder, file, before } = cutShort(inUse, waits);
      const there = names(folder), waiting = readFileSync(`${file}.new`, "utf8");
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() })).toThrowError(new RegExp(`key to your money is ${inUse}`));
      expect(names(folder)).toEqual(there);
      expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(before);
      expect(readFileSync(`${file}.new`, "utf8")).toBe(waiting);
    });

    it("leaves a file alone that opens the wallet, whatever waits beside it", () => {
      const userDataPath = profile();
      const secret = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
      makeWallet(userDataPath, secret);
      newUnlockSecret({ userDataPath, sealer: sealer() });
      expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(secret)).toBe(true);
      expect(names(join(userDataPath, "wallet"))).toEqual(["unlock.json", "unlock.json.new"]);
    });

    it("says what it says without it while secure storage cannot be used, and changes nothing", () => {
      const { userDataPath, folder } = cutShort("another wallet's");
      const there = names(folder);
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false) })).toThrowError(/cannot open the key to your money/);
      expect(names(folder)).toEqual(there);
    });

    it("finds the secret in the login keychain too, where the sealer could not keep it", () => {
      const userDataPath = profile();
      const items = new Map<string, string>();
      const keychain: KeychainLike = { get: (s, a) => items.get(`${s}/${a}`), set: (s, a, v) => { items.set(`${s}/${a}`, v); }, delete: (s, a) => { items.delete(`${s}/${a}`); } };
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
      const made = newUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
      makeWallet(userDataPath, made.secret);
      // Dropped by mistake, it stays: nothing else opens the wallet that is here.
      made.drop();
      expect(items.size).toBe(1);
      expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(), keychain }).equals(made.secret)).toBe(true);
      expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).toContain("macos-keychain:v1");
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("opens the wallet from where the secret is while it cannot be put in its place", () => {
      const { userDataPath, folder, made } = cutShort("damaged");
      const there = names(folder);
      chmodSync(folder, 0o500);
      try {
        expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(made.secret)).toBe(true);
        expect(names(folder)).toEqual(there);
      } finally { chmodSync(folder, 0o700); }
      expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() }).equals(made.secret)).toBe(true);
      expect(names(folder)).toEqual(["unlock.json", expect.stringMatching(/^unlock\.json\.replaced-\d+$/)]);
    });
  });

  it("knows whether a secret opens the wallet that is here", () => {
    const userDataPath = profile();
    const secret = randomBytes(32);
    // Nothing to open yet.
    expect(opensWallet(userDataPath, secret)).toBe(true);
    const { file, vault } = makeWallet(userDataPath, secret);
    expect(opensWallet(userDataPath, secret)).toBe(true);
    expect(opensWallet(userDataPath, randomBytes(32))).toBe(false);
    for (const other of [{ ...vault, version: 2 }, { ...vault, kdf: { ...vault.kdf, N: 1 } }, {}]) {
      writeFileSync(file, JSON.stringify(other));
      expect(opensWallet(userDataPath, secret)).toBe(false);
    }
  });

  it("falls back to the login keychain where that is allowed", () => {
    const userDataPath = profile();
    const items = new Map<string, string>();
    const keychain: KeychainLike = {
      get: (service, account) => items.get(`${service}/${account}`),
      set: (service, account, secret) => void items.set(`${service}/${account}`, secret),
    };
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect(items.size).toBe(1);
    expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).toContain("macos-keychain:v1");
    const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect(again.equals(first)).toBe(true);
  });

  describe("on Linux, where Electron may offer no real storage", () => {
    function keyring(): { keychain: KeychainLike; items: Map<string, string> } {
      const items = new Map<string, string>();
      return {
        items,
        keychain: {
          get: (service, account) => items.get(`${service}/${account}`),
          set: (service, account, secret) => void items.set(`${service}/${account}`, secret),
        },
      };
    }

    it("keeps the secret in the desktop keyring and says so beside the wallet", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      expect(first).toHaveLength(32);
      expect([...items.values()]).toEqual([first.toString("base64")]);
      const onDisk = readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8");
      expect(JSON.parse(onDisk)).toEqual({ sealed: "linux-keyring:v1" });
      expect(onDisk).not.toContain(first.toString("base64"));
    });

    it("reads a keyring-held secret back even on a run where the sealer works", () => {
      const userDataPath = profile();
      const { keychain } = keyring();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring" });
      expect(again.equals(first)).toBe(true);
    });

    it("prefers the sealer for a new wallet when it can protect the secret", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring" });
      expect(items.size).toBe(0);
      expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).not.toContain("linux-keyring:v1");
    });

    // `--hosted-market` gives its own start a keyring backend. The app's icon starts without it, in the same session.
    const hosted = { platform: "linux", argv: ["agenc-desktop", "--hosted-market"] } as const;
    const icon = { platform: "linux", argv: ["agenc-desktop"] } as const;

    it("keeps a new secret of a hosted Market start where the app's icon reads it too", () => {
      const userDataPath = profile();
      const { keychain } = keyring();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring", ...hosted });
      const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring", ...icon });
      expect(again.equals(first)).toBe(true);
    });

    it("seals it on a hosted start without a keyring tool, and an earlier one still opens with the sealer", () => {
      const userDataPath = profile();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), ...hosted });
      expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).not.toContain("linux-keyring:v1");
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), ...icon })).toThrowError(/cannot open the key to your money/);
      const { keychain, items } = keyring();
      expect(loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring", ...hosted }).equals(first)).toBe(true);
      expect(items.size).toBe(0);
    });

    it("never replaces a keyring-held secret it cannot reach today", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      const before = [...items.values()];
      // No keyring on this run (no session bus, or the tool was removed).
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true) })).toThrowError(/Unlock your keyring/);
      // The keyring is there but the item is gone.
      const empty = keyring();
      expect(() =>
        loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain: empty.keychain, keychainKind: "linux-keyring" }),
      ).toThrowError(/is not in your keyring any more/);
      expect(empty.items.size).toBe(0);
      expect([...items.values()]).toEqual(before);
      expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8"))).toEqual({ sealed: "linux-keyring:v1" });
    });

    it("refuses to create a wallet when the keyring will not take the secret", () => {
      const failing: KeychainLike = {
        get: () => undefined,
        set: () => {
          throw new Error("The keyring could not store the secret safely");
        },
      };
      const userDataPath = profile();
      expect(() =>
        loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain: failing, keychainKind: "linux-keyring" }),
      ).toThrowError(/no secure storage/);
      expect(marketSecretExists(userDataPath)).toBe(false);
    });
  });
});
