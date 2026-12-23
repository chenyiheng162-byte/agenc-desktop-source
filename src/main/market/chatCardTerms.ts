/**
 * Only a card mapped to the displayed Desktop session can also appear inline
 * (chatCardIds). A tool cannot see that transcript. Give the place that works
 * for every pending approval, including an outside agent with no Desktop chat.
 */

/** The wallet's sentences, each with what Desktop says instead. */
const WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  // The call can finish before the user answers. Keep the report true after either answer.
  [/^Waiting for the user to approve (.+?) in the Market panel\. Nothing has been spent\. Call market_status with this job_id after they answer\.$/,
    "Asked the user to approve $1. They can review the card under Waiting for you in Market. Nothing is spent before their yes. If they ask later, market_status with this job_id says what became of it."],
  [/ in the Market panel\. Nothing has been spent\./g, " under Waiting for you in Market. Nothing has been spent."],
  [/approval in the Market panel/g, "approval under Waiting for you in Market"],
  [/approve it in the Market panel/g, "approve it under Waiting for you in Market"],
  [/Say so plainly and wait; never ask/g, "Say plainly what you asked for. Never ask"],
  // File links and other references to Market need not be approval cards.
  [/the Market panel/g, "Market"],
];

export function inChatCardWords(text: string): string {
  let said = text;
  for (const [from, to] of WORDS) said = said.replace(from, to);
  return said;
}

/**
 * A job that needs the person's yes, as a hire's or a request's answer gives it: its status words said so
 * they stay true once they answer (rt14 run on this PC: Claude Code read "Waiting for your approval" and
 * told the person "it is not live yet. It is waiting for your approval" under the card's "Posted.").
 */
export const ASKED_JOB_WORDS = "The user was asked to review the card under Waiting for you in Market.";

function askedJobWords<T>(value: T): T {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const job = (value as { job?: unknown }).job;
  if (job === null || typeof job !== "object" || (job as { status?: unknown }).status !== "needs_approval" || typeof (job as { status_text?: unknown }).status_text !== "string") return value;
  return { ...value, job: { ...job, status_text: ASKED_JOB_WORDS } } as T;
}

/** Fields that hold other people's words, or the agent's own: they pass as they were written. */
const WRITTEN: ReadonlySet<string> = new Set(["untrusted_content", "untrusted_request", "request", "acceptance", "service", "posted_request", "name",
  "what_you_get", "asks_for", "hands_back", "terms", "other_services", "text", "body", "reason", "review_record"]);

/** A wallet tool's answer, its words said the same way (message and every note inside it). Nothing else changes. */
export function inChatCardAnswer<T>(value: T): T {
  return askedJobWords(inChatCardValue(value));
}

function inChatCardValue<T>(value: T): T {
  if (typeof value === "string") return inChatCardWords(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map(item => { const said = inChatCardValue(item); if (said !== item) changed = true; return said; });
    return (changed ? items : value) as T;
  }
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const said = WRITTEN.has(key) ? item : inChatCardValue(item);
      if (said !== item) changed = true;
      out[key] = said;
    }
    return (changed ? out : value) as T;
  }
  return value;
}
