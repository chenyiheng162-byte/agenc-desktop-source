/**
 * Making a wallet, new or from a backup. All of it happens in a folder beside
 * the wallet's place, each check in a new process of the wallet service. What
 * `openAgain` returns was read back from its place on the disk and opened
 * with the person's passphrase.
 */
import { spawn } from "node:child_process";
import type { WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { AgentView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import type { OpenWallet, WalletLink } from "../background/wallet.js";
import { BotFailure, type BotConfig, type BotPaths, type GuardMethod, type GuardMethods } from "../contract.js";
import { makeOwnerKey, readKey } from "../store/key.js";
import { readBackupHeader } from "./backups.js";
import type { Home, StateNote } from "./home.js";
import { restoreNote } from "./restored.js";
import { ownerSecret, saltOf } from "./secret.js";

/** The bot's own wallet among the agents of this wallet. */
export const BOT_SCOPE = "grok-bot";
const BOT_NAME = "Bot";
const RESTORE_MS = 5 * 60_000;

export interface Making {
  readonly home: Home;
  readonly network: BotConfig["network"];
  /** Version of this program, noted beside the wallet. */
  readonly version: string;
  /** Starts the wallet service on the given paths, in a new process each time. */
  readonly open: OpenWallet;
  /** The wallet service's program, for its `restore`. */
  readonly program: readonly string[];
  readonly now: () => number;
  /** What happens now, for the screen. */
  readonly say: (line: string) => void;
  /** Several wallets in a backup could be the bot's. Only the owner knows. */
  readonly whichBot: (agents: readonly AgentView[]) => Promise<AgentView | "new">;
  readonly log: (line: string) => void;
}

/** What it takes to open a wallet that is there. */
type Opening = Pick<Making, "home" | "network" | "open" | "log">;

export interface BackupSource {
  readonly file: string;
  /** The recovery code, with its dashes: the password of the file. */
  readonly code: string;
}

const failed = (sentence: string) => new BotFailure("failed", sentence);
const NOT_WHOLE = "This file is not a whole AgenC backup. Send it to this computer again, or take another one.";
const base64 = (secret: Uint8Array): string => Buffer.from(secret).toString("base64");

/** The guard's methods. Their types are ours until the client that Desktop carries has them. */
export const guard = <M extends GuardMethod>(client: WalletClient, method: M, params: GuardMethods[M]["params"]): Promise<GuardMethods[M]["result"]> =>
  client.call(method as unknown as WalletMethod, params as never) as Promise<never>;

/** One new process of the wallet service, ended again before this returns. */
async function withWallet<T>(making: Opening, paths: BotPaths, work: (owner: WalletClient) => Promise<T>): Promise<T> {
  const unlockSecret = readKey(paths.machineKey);
  if (unlockSecret === null) throw failed("The key file of the bot's wallet is missing. Restore the backup.");
  const link: WalletLink = await making.open({ paths, network: making.network, unlockSecret, onEvent: () => undefined, log: making.log });
  try {
    return await work(link.owner);
  } finally {
    await link.close();
  }
}

/** Only what is on this computer: a setup must not wait for the network. */
async function localOverview(owner: WalletClient): Promise<WalletOverview> {
  const view = await owner.call("overview", { localOnly: true });
  if (!view.capabilities.includes("owner-guard-v1")) throw failed("This copy of AgenC cannot lock a wallet with a passphrase. Install it again.");
  return view;
}

/**
 * The bot's wallet, with the money in it. Its scope tells it. A backup from before the scope was kept has none: then it is
 * the one that is called Bot, or the only one without a scope, and the owner is asked when there are several. "new": the
 * bot gets one of its own.
 */
export async function botAmong(agents: readonly AgentView[], ask: Making["whichBot"]): Promise<AgentView | "new"> {
  const [named] = agents.filter(({ scope }) => scope === BOT_SCOPE);
  if (named) return named;
  const free = agents.filter(({ scope }) => scope === null);
  const called = free.filter(({ name }) => name === BOT_NAME);
  if (called.length === 1) return called[0]!;
  if (free.length < 2) return free[0] ?? "new";
  return ask(free);
}

type Identity = Pick<BotConfig, "owner" | "bot" | "agentId">;

/** Open the wallet in a new process and see that the passphrase and both addresses are the ones just made. */
async function checkAgain(making: Opening, paths: BotPaths, passphrase: Uint8Array, expected: Identity): Promise<void> {
  const secret = await ownerSecret(passphrase, saltOf(expected.owner));
  try {
    await withWallet(making, paths, async (owner) => {
      const state = await guard(owner, "owner.state", {});
      if (!state.enrolled) throw failed("The wallet came back from the disk without its lock.");
      await guard(owner, "owner.check", { secret: base64(secret) });
      const view = await localOverview(owner);
      const bot = view.agents.find((agent) => agent.id === expected.agentId);
      if (view.main.address !== expected.owner || bot?.address !== expected.bot) {
        throw failed("The wallet that came back from the disk is not the one that was made.");
      }
    });
  } finally {
    secret.fill(0);
  }
}

/** Unpack a backup into an empty wallet folder: the owner's key straight under the passphrase, the bot's under this computer's machine key. */
function unpack(making: Making, paths: BotPaths, source: BackupSource, secret: Uint8Array): Promise<void> {
  const [program, ...before] = making.program;
  const unlockSecret = readKey(paths.machineKey);
  return new Promise((resolve, reject) => {
    const child = spawn(program!, [...before, "restore", "--file", source.file, "--data-dir", paths.wallet, "--network", making.network],
      { cwd: making.home.paths.home, stdio: ["pipe", "ignore", "pipe"], timeout: RESTORE_MS, killSignal: "SIGKILL" });
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { said = (said + text).slice(-4_000); });
    child.once("error", () => reject(failed("The wallet program could not start.")));
    child.once("close", (code) => {
      if (code === 0) return resolve();
      making.log(`restore: ${said}`);
      if (/password does not open/i.test(said)) reject(new BotFailure("bad_input", "This code does not open this file. Is it the code of another backup?"));
      else if (/newer version/i.test(said)) reject(new BotFailure("bad_input", "This backup was made by a newer AgenC. Update AgenC first, then try again."));
      else reject(new BotFailure("bad_input", NOT_WHOLE));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${JSON.stringify({ unlockSecret, password: source.code, owner: { guard: true, secret: base64(secret) } })}\n`);
  });
}

/**
 * Build a wallet and move it into place. The passphrase stays the caller's to
 * clear. "kept": AgenC makes one and keeps it beside the wallet, for a wallet
 * that is looked after in the chat. Whatever goes wrong before the move leaves
 * the folder as it was.
 */
export async function makeWallet(making: Making, words: Uint8Array | "kept", source: BackupSource | null): Promise<{ readonly aside: string | null }> {
  const { home } = making;
  const staged = home.stage();
  const paths = home.within(staged);
  let kept: Buffer | null = null;
  let moved = false;
  let note: StateNote | undefined;
  try {
    const passphrase = words === "kept" ? kept = Buffer.from(makeOwnerKey(paths.ownerKey)) : words;
    if (source !== null) {
      making.say("Opening the backup.");
      const header = readBackupHeader(source.file);
      if (header === null) throw new BotFailure("bad_input", NOT_WHOLE);
      note = restoreNote(making.now(), header.createdAt);
      const secret = await ownerSecret(passphrase, saltOf(header.main));
      try {
        await unpack(making, paths, source, secret);
      } finally {
        secret.fill(0);
      }
    }
    making.say(source === null ? "Making the wallet and locking it with your passphrase." : "Locking the wallet with your passphrase.");
    const made = await withWallet(making, paths, async (owner): Promise<Identity> => {
      const before = await localOverview(owner);
      const secret = await ownerSecret(passphrase, saltOf(before.main.address));
      try {
        const { enrolled } = await guard(owner, "owner.state", {});
        if (!enrolled) await guard(owner, "owner.enroll", { secret: base64(secret) });
        const found = await botAmong(before.agents, making.whichBot);
        const bot = found !== "new" ? found : await guard(owner, "owner.run", {
          secret: base64(secret), method: "agents.create", params: { name: BOT_NAME, scope: BOT_SCOPE },
        }) as AgentView;
        return { owner: before.main.address, bot: bot.address, agentId: bot.id };
      } finally {
        secret.fill(0);
      }
    });
    making.say("Closing it and opening it again from the disk.");
    await checkAgain(making, paths, passphrase, made);
    const { aside } = home.commit(staged, {
      v: 1, version: making.version, network: making.network, createdAt: making.now(), ownerSalt: saltOf(made.owner), ...made,
    }, making.now(), note);
    moved = true;
    return { aside };
  } finally {
    kept?.fill(0);
    if (!moved) home.discard(staged);
  }
}

/** Open the wallet that is in place, with nothing but its files and the passphrase. */
export async function openAgain(making: Opening, passphrase: Uint8Array): Promise<BotConfig> {
  const config = making.home.config();
  if (config === null) throw failed("The wallet is not in its place. Please start the setup again.");
  if (config.network !== making.network) throw failed("The wallet in this folder belongs to another network.");
  await checkAgain(making, making.home.paths, passphrase, config);
  return config;
}
