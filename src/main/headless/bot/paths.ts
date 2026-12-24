/** Where the headless Market keeps its files. Everything is private to the account: folders 0700, files 0600. */
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, type Stats } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { BotFailure, type BotPaths } from "./contract.js";

/** The longest socket path every system takes, as the wallet service counts it. */
const MAX_SOCKET_BYTES = 100;

export function botPaths(home = process.env.AGENC_MARKET_HOME || join(homedir(), ".agenc-market")): BotPaths {
  if (!isAbsolute(home)) throw new BotFailure("bad_input", "AGENC_MARKET_HOME must be an absolute path.");
  const state = join(home, "state");
  let run = join(home, "run");
  // A deep home gets its sockets in a private folder under the temporary folder, named after it.
  if (Buffer.byteLength(join(run, "wallet.sock")) > MAX_SOCKET_BYTES)
    run = join(tmpdir(), "agenc-market-" + (process.getuid?.() ?? 0), createHash("sha256").update(home).digest("hex").slice(0, 16));
  return {
    home,
    config: join(home, "config.json"),
    machineKey: join(home, "secret", "machine.key"),
    ownerKey: join(home, "secret", "owner.key"),
    wallet: join(home, "wallet"),
    events: join(state, "events.jsonl"),
    notices: join(state, "notices.jsonl"),
    asks: join(state, "asks.json"),
    told: join(state, "told.json"),
    takeJobs: join(state, "take-jobs.json"),
    strangers: join(home, "strangers.txt"),
    cards: join(home, "cards.json"),
    jobs: join(home, "jobs"),
    backups: join(home, "backups"),
    log: join(home, "log", "run.log"),
    connection: join(home, "secret", "connection.json"),
    installId: join(home, "state", "install-id"),
    run,
    lock: join(run, "lock.db"),
    socket: join(run, "bot.sock"),
    walletSocket: join(run, "wallet.sock"),
    alive: join(run, "alive.json"),
    waiting: join(run, "waiting.json"),
    box: join(run, "box"),
  };
}

/** A link or somebody else's folder is not ours. */
function assertOurs(folder: string, info: Stats): void {
  if (!info.isDirectory() || info.uid !== (process.getuid?.() ?? info.uid))
    throw new BotFailure("failed", `The folder ${folder} belongs to somebody else. AgenC does not use it.`);
}

/** Makes a folder private to this account, or says plainly why it is not. */
export function privateFolder(folder: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const info = lstatSync(folder);
  assertOurs(folder, info);
  if (info.mode & 0o077) chmodSync(folder, 0o700);
  return folder;
}

/** For who only talks to a program that runs already. Under the temporary folder every account could have made the folder first. Makes nothing. */
export function assertOwnSockets({ home, run }: BotPaths): void {
  if (run.startsWith(home)) return;
  for (const folder of [join(run, ".."), run]) {
    const info = lstatSync(folder, { throwIfNoEntry: false });
    if (info) assertOurs(folder, info);
  }
}

export function prepareFolders(paths: BotPaths): void {
  for (const folder of [paths.home, join(paths.home, "secret"), join(paths.home, "state"), join(paths.home, "log"),
    paths.wallet, paths.jobs, paths.backups]) privateFolder(folder);
  // Under the temporary folder the parent is ours as well.
  if (!paths.run.startsWith(paths.home)) privateFolder(join(paths.run, ".."));
  privateFolder(paths.run);
  privateFolder(paths.box);
}
