/**
 * Start, stop and look at the background part of the version in use. An update runs as the old version and has to get on
 * with every later one, so it only uses what stays the same in all of them: the commands `run`, `stop` and
 * `status --json`, the lock, the step events, and the wallet service's own `update-status`.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { botPaths } from "../paths.js";
import { decidedInChat } from "../store/key.js";
import { LAUNCHER } from "./packageTree.js";
import type { Places } from "./places.js";
import { CANNOT_TELL, type Background } from "./switchVersion.js";

/** Waiting is counted in looks, not in time: the computer can sleep in between, and then no clock is right. */
const LOOK_MS = 250;
/** Long enough for the wallet to open and to look up every step on a slow connection. */
const START_MS = 90_000;
const STOP_MS = 90_000;
/** A part that never answered has nothing in hand, so it does not get long. */
const NEW_STOP_MS = 15_000;

const PAYMENT_OPEN = "A payment on the marketplace is not confirmed yet.";

/** What the wallet's own reader says about the job in hand and about payments (`service.mjs update-status --payments --held`). */
const OPEN_WORDS: Record<string, string> = {
  working: "The bot has a paid job in hand.",
  decision: "A paid job waits for a decision on the AgenC screen.",
  submitting: "A paid job is being delivered.",
  sending: "A paid job is being delivered.",
  correcting: "The bot is correcting a paid job.",
  releasing: "A paid job is being given back.",
  refund: "A paid job is being given back.",
  restoreConsent: "The restored wallet waits for a yes. Open the AgenC screen first.",
  paying: PAYMENT_OPEN,
  ordered: "The price of an order is held on the marketplace. It can only come back while AgenC is installed.",
  unpaid: "A delivered job is not paid yet. Without AgenC nobody collects the pay when the buyer does not answer.",
};

/** The two that wait for a word of the person, where they give it in the chat. */
const IN_THE_CHAT: Record<string, string> = {
  decision: "A paid job waits for a decision of the person. market_status names it.",
  restoreConsent: "The restored wallet waits for a yes. market_work with action next asks for it.",
};

/** What was signed can land for about a minute. A step that is older and has no end is known to the wallet's own reader or to nobody. */
const STEP_MS = 10 * 60_000;

/** Whether a step began just now and has no end yet. The last word about each one counts. A half-written last line never went out. */
export function stepsOpen(text: string, now = Date.now()): boolean {
  const open = new Map<string, boolean>();
  for (const line of text.split("\n")) {
    if (!line.includes('"step"')) continue;
    let event: { type?: unknown; op?: unknown; state?: unknown; at?: unknown };
    try { event = JSON.parse(line) as typeof event; } catch { continue; }
    if (event.type !== "step" || typeof event.op !== "string" || typeof event.at !== "number") continue;
    open.set(event.op, (event.state === "begun" || event.state === "unknown") && Math.abs(now - event.at) < STEP_MS);
  }
  return [...open.values()].includes(true);
}

/** The background part holds this lock as long as it lives. Only a read is tried, which never keeps it from starting. */
export function lockHeld(file: string): boolean {
  if (!existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=0");
    db.prepare("SELECT count(*) FROM sqlite_master").get();
    return false;
  } catch (error) {
    if ((error as { errcode?: number }).errcode === 5) return true;
    throw error;
  } finally { db.close(); }
}

interface Started { readonly child: ChildProcess; ended: number | null; answered: boolean }

export function backgroundOf(places: Places, node: string, wait = { start: START_MS, stop: STOP_MS, unanswered: NEW_STOP_MS }): Background {
  const paths = botPaths(places.state);
  const command = join(places.current, LAUNCHER);
  const env: NodeJS.ProcessEnv = { ...process.env, AGENC_MARKET_HOME: places.state };
  const ask = (args: string[], ms: number) => promisify(execFile)(command, args, { timeout: ms, env, cwd: places.home });
  let started: Started | null = null;

  const running = async () => lockHeld(paths.lock);
  /** Without setup there is no wallet to wait for. With one, the version only counts once its wallet is open. */
  async function ready(): Promise<boolean> {
    if (!await running()) return false;
    try {
      const { setup, ready } = JSON.parse((await ask(["status", "--json"], 15_000)).stdout) as { setup?: unknown; ready?: unknown };
      return existsSync(paths.config) ? setup === true && ready === true : true;
    } catch { return false; }
  }
  async function gone(ms: number): Promise<boolean> {
    for (let looks = ms / LOOK_MS; ; looks -= 1) {
      if (!await running()) return true;
      if (looks <= 0) return false;
      await pause(LOOK_MS);
    }
  }
  return {
    running,

    async open(held = false) {
      if (existsSync(paths.wallet)) {
        let word: string;
        try {
          const { stdout } = await promisify(execFile)(node, [join(places.current, "service.mjs"), "update-status", "--data-dir", paths.wallet, "--payments", ...(held ? ["--held"] : [])],
            { timeout: 30_000, maxBuffer: 64 * 1024, env: process.env });
          word = stdout.trim();
        } catch { return CANNOT_TELL; }
        if (word !== "idle") return (decidedInChat(paths) && IN_THE_CHAT[word]) || OPEN_WORDS[word] || CANNOT_TELL;
      }
      try { return existsSync(paths.events) && stepsOpen(readFileSync(paths.events, "utf8")) ? PAYMENT_OPEN : null; }
      catch { return CANNOT_TELL; }
    },

    async stop() {
      if (!await running()) return;
      const unanswered = started !== null && !started.answered;
      const ms = unanswered ? wait.unanswered : wait.stop;
      await ask(["stop"], ms).catch(() => { /* The lock says whether it ended. */ });
      if (await gone(ms)) return;
      if (unanswered && started!.child.pid !== undefined) {
        // It has its own process group. The wallet ends with it, and every step was written down before it was sent.
        try { process.kill(-started!.child.pid, "SIGKILL"); } catch { /* It just ended. */ }
        if (await gone(5_000)) return;
      }
      throw new Error("AgenC is still finishing a step and did not stop yet.");
    },

    async start() {
      const note = join(places.programs, ".start.log");
      const out = openSync(note, "w", 0o600);
      // While the version changes the command starts nothing for anybody else. This start is part of the change.
      const child = spawn(command, ["run"], { cwd: places.home, detached: true, stdio: ["ignore", "ignore", out], env: { ...env, AGENC_MARKET_CHANGE: "1" } });
      closeSync(out);
      const mine: Started = started = { child, ended: null, answered: false };
      child.once("error", () => { mine.ended = 127; });
      child.once("exit", (code, signal) => { mine.ended = code ?? (signal === null ? 1 : 128); });
      child.unref();
      try {
        for (let looks = wait.start / LOOK_MS; looks > 0; looks -= 1, await pause(LOOK_MS)) {
          // 0 means that another one runs already. That one still has to answer.
          if (mine.ended !== null && mine.ended !== 0) {
            const said = readFileSync(note, "utf8").trim().split("\n").at(-1)?.slice(0, 200);
            throw new Error(said || `It ended at once with code ${mine.ended}.`);
          }
          if (await ready()) { mine.answered = true; return; }
        }
        throw new Error(`It did not answer within ${Math.round(wait.start / 1000)} seconds.`);
      } finally { rmSync(note, { force: true }); }
    },
  };
}
