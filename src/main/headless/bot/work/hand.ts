/**
 * The program the wallet service asks before it takes a job, and again before it would run one: `ready <home>`.
 * Exit 0 only while a bot waits for work and no job is held, or while a yes of the owner lets the bot work here. The bot does the work itself, so no program ever runs for
 * a job: with a job held the answer is no, the service then keeps the job and leaves its lane free for the delivery.
 */
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { BotContext, BotPaths } from "../contract.js";
import { botPaths } from "../paths.js";
import { writeWhole } from "../store/lines.js";

const read = (file: string): unknown => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

export function waiting(home: string, now = Date.now()): boolean {
  const until = (read(botPaths(home).waiting) as { until?: number } | null)?.until;
  return typeof until === "number" && until > now;
}

const letIn = ({ run }: Pick<BotPaths, "run">): string => join(run, "let-in.json");
const LET_IN_MS = 4 * 60_000;

/**
 * A step of the owner that lets the bot work on this computer: going on after a restore, and the registration. The service asks once whether it can
 * work here. The answer is yes while `step` runs, also with a job in hand: a restored wallet can hold one, and it cannot be delivered before that.
 */
export async function lettingIn<T>({ paths, now }: Pick<BotContext, "paths" | "now">, step: () => Promise<T>): Promise<T> {
  writeWhole(letIn(paths), JSON.stringify({ until: now() + LET_IN_MS }) + "\n");
  try { return await step(); }
  finally { try { unlinkSync(letIn(paths)); } catch { /* it is gone already */ } }
}

function lets(home: string, now = Date.now()): boolean {
  const until = (read(letIn(botPaths(home))) as { until?: number } | null)?.until;
  return typeof until === "number" && until > now && until < now + 2 * LET_IN_MS;
}

/** Any network's folder, any agent: there is one of each. A claim that is just being made is not held yet: its own check asks here. */
export function holdsJob(home: string): boolean {
  const { wallet } = botPaths(home);
  try {
    return readdirSync(wallet, { recursive: true }).some(file => {
      if (!/(^|\/)earn\/[^/]+\/state\.json$/.test(String(file))) return false;
      const claim = (read(join(wallet, String(file))) as { openClaim?: { phase?: string } | null } | null)?.openClaim;
      return !!claim && claim.phase !== "claiming";
    });
  } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

export async function hand(args: string[]): Promise<number> {
  const [word, home] = args;
  return word === "ready" && home && (lets(home) || (waiting(home) && !holdsJob(home))) ? 0 : 1;
}
