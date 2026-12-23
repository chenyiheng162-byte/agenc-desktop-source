/**
 * Routines of the chat app. Nothing here runs while the computer sleeps, so whoever leaves while something goes on is asked
 * whether the bot shall look by itself. AgenC sees none of the app's routines: a run says that it is one (market_status).
 */
import type { BotContext } from "./contract.js";
import { inChat } from "./words.js";

const DAY_MS = 86_400_000;
/** The answers of one turn may all carry the question. */
const TURN_MS = 10 * 60_000;

/**
 * The app may give a run the conversation of the chat in which the routine was made, and nobody hears it end. The calls of
 * a run follow each other within seconds. Whoever calls later than that is the person, who has read what the run told them.
 * It is short on purpose: a person who is in the chat while a routine runs must not have to say yes twice. A run that has a
 * job to do needs longer.
 */
const QUIET_MS = 20_000, WORK_MS = 10 * 60_000;

/** When a run was given a job first. One that stays in hand for hours, such as a print, must not take the person's yes away after every run. */
const given = new Map<string, number>();
/** Conversations that are a run, with the time at which it is over without another call, and the last one that was asked. For as long as this process lives, the rest stands in the events. */
const runs = new Map<string, number>();
let asked = { chat: "", at: 0 };
const nameOf = (ctx: BotContext, session: string) => `${ctx.paths.home} ${session}`;
/** Today or yesterday. */
const lately = (ctx: BotContext, what: string) => [0, 1].some(ago => ctx.events.has(`${what}:${Math.floor(ctx.now() / DAY_MS) - ago}`));
const note = (ctx: BotContext, what: "routine_ran" | "routine_offered") => ctx.events.add(`${what}:${Math.floor(ctx.now() / DAY_MS)}`, { type: "run", what });

/** What one run is told. It knows nothing of the conversation in which the routine was made. */
export const ROUTINE = "\"This is a run of a routine that is set up already. Ask AgenC Market for market_status with routine true. Go on with work in hand, do an order that it names, and start no other job. Tell me about payments and about what waits for me, and how I answer it. This is no yes to a payment. When nothing is new, say only: Nothing new. Answer in <language>.\"";

export function routineRuns(ctx: BotContext, session: string): void {
  runs.set(nameOf(ctx, session), ctx.now() + QUIET_MS);
  note(ctx, "routine_ran");
}
/** A run got an answer. A job that it was given just now is work until it is handed in or given back. */
export function runGoesOn(ctx: BotContext, session: string, { state, job, round }: Record<string, unknown> = {}): void {
  const run = nameOf(ctx, session), until = runs.get(run) ?? 0, now = ctx.now();
  if (now >= until) return;
  const name = `${run} ${String(job)} ${String(round)}`, since = given.get(name) ?? now;
  if (state === "yours") given.set(name, since);
  runs.set(run, state === "yours" && now - since <= WORK_MS ? now + WORK_MS : state === "sent" || state === "given_back" ? now + QUIET_MS : Math.max(until, now + QUIET_MS));
}
/** Whether this conversation is a run right now. A run ends with its answer: it waits for no orders and looks for nothing new. */
export const inRun = (ctx: BotContext, session: string): boolean => ctx.now() < (runs.get(nameOf(ctx, session)) ?? 0);
/** Ends an answer that takes no word of a person from a run. They may have written it just now, right after they read what the run told. */
export function onceMore(ctx: BotContext, session: string): string {
  const left = (runs.get(nameOf(ctx, session)) ?? 0) - ctx.now(), minutes = Math.ceil(left / 60_000);
  return `Tell the person what waits, they answer in their next message. If they wrote this just now, right after the routine, tell them only this: Please write it once more in ${left <= QUIET_MS ? "half a minute" : minutes > 1 ? `${minutes} minutes` : "a minute"}, so soon after a routine it does not count yet. Then call nothing until they write.`;
}

/**
 * The last line of an answer after which something goes on without the person, or nothing: the question comes once, not in
 * a run and not where a routine ran lately. `turn`: this answer belongs to the turn in which the thing began.
 */
export function offerRoutine(ctx: BotContext, session: string, looks: "whether somebody delivered" | "whether it is paid", turn = true): string {
  const chat = nameOf(ctx, session), again = turn && asked.chat === chat && ctx.now() - asked.at < TURN_MS;
  if (runs.has(chat) || lately(ctx, "routine_ran") || (lately(ctx, "routine_offered") && !again)) return "";
  if (!again) asked = { chat, at: ctx.now() };
  note(ctx, "routine_offered");
  return `\nAsk the person this in your answer, once in a chat: Shall I set up a routine that looks every 2 hours ${looks}? Without one nobody hears of anything, because ${inChat() ? "I sleep" : "this computer sleeps"} when nobody writes.`;
}
