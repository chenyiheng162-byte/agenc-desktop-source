/** Finds the background part, or starts it. The connector and the owner's screen both come through here. */
import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, openSync, readFileSync, statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { BotFailure, type BotClient, type BotPaths, type ClientRole } from "../contract.js";
import { ofDisk } from "../answers.js";
import { connectBot } from "../channel/client.js";
import { prepareFolders } from "../paths.js";
import { nodeCommand, programFile } from "../programs.js";

export type LiveClient = BotClient & { readonly closed: Promise<void> };

/** After an update an old connector still runs from the old folder. The installed command starts the version in use. */
function runCommand(): readonly string[] {
  const command = process.env.AGENC_MARKET_COMMAND;
  // A chat that was open during the removal still has its connector.
  if (command && !existsSync(command)) throw new BotFailure("failed", "AgenC was removed from this computer.");
  return command ? [command, "run"] : [...nodeCommand(programFile()), "run"];
}

/** On its own: it goes on when the chat, the terminal or the connector that started it ends. Says the code it ended with, or null. */
export function startBackground(paths: BotPaths, [program, ...argv]: readonly string[] = runCommand()): () => number | null {
  let code: number | null = null;
  prepareFolders(paths);
  const log = openSync(paths.log, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    const child = spawn(program!, argv, {
      cwd: paths.home, detached: true, stdio: ["ignore", log, log],
      env: { ...process.env, AGENC_MARKET_HOME: paths.home },
    });
    child.once("error", () => { code = 127; });
    child.once("exit", ended => { code = ended ?? 128; });
    child.unref();
  } finally { closeSync(log); }
  return () => code;
}

/** It ends with this code when not even its reason could be written into the log. */
export const NO_WORD = 74;
const logged = (paths: BotPaths): number => statSync(paths.log, { throwIfNoEntry: false })?.size ?? 0;
/** What it said last, for people. A line with a time is its log and no reason, and so is what stood there before. */
function lastWords(paths: BotPaths, from: number): string {
  let said = "";
  try { said = readFileSync(paths.log).subarray(from <= logged(paths) ? from : 0).toString("utf8"); } catch { /* nothing was written */ }
  return said.trim().split("\n").filter(line => !/^\d{4}-\d\d-\d\dT/.test(line)).at(-1)?.slice(0, 300) || "Try again in a minute.";
}

/** `setup`: also when AgenC is not set up yet, for the owner's screen. */
export async function ensureBackground(paths: BotPaths, as: ClientRole, { setup = false, waitMs = 20_000, start = startBackground } = {}): Promise<LiveClient> {
  const there = await connectBot(paths, as);
  if (there) return there;
  if (!setup && !existsSync(paths.config)) throw new BotFailure("not_set_up", "AgenC is not set up on this computer yet.");
  const from = logged(paths), ended = start(paths);
  for (const end = Date.now() + waitMs; Date.now() < end;) {
    await delay(200);
    const client = await connectBot(paths, as).catch(() => null);
    if (client) return client;
    // 0: another one runs already, and it answers soon.
    const code = ended();
    if (code) {
      const why = lastWords(paths, from);
      throw ofDisk(code === NO_WORD ? "disk is full" : why) ?? new BotFailure("failed", `AgenC cannot start now. ${why}`, "later");
    }
  }
  throw new BotFailure("starting", "AgenC is still starting. Try again in a few seconds.", "later");
}
