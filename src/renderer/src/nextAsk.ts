import type { PermissionDecisionPayload } from "../../shared/types.js";

/** Longer than a double click: the moment Market's cards keep too (`CARD_SETTLE_MS`). */
export const NEXT_ASK_MS = 700;

/** The request the person answered last, and when. */
let last = { id: "", at: Number.NEGATIVE_INFINITY };

/** The answer lets something happen. A no, "keep planning" and the answer to a question do not. */
export const allowsSomething = (decision: PermissionDecisionPayload): boolean =>
  decision.behavior === "allow" && decision.askUserQuestionInput === undefined && decision.exitPlan?.action !== "revise";

/**
 * Whether what the person pressed counts for this request. When one is answered the next one waiting takes its
 * place at once, so the second click of a double click lands on a request nobody has read. Such a click allows
 * nothing: the request stays as it is, and a click a moment later counts. What lets nothing happen (`allows`
 * false) counts at once.
 */
export function answersThisAsk(id: string, allows = true, now: number = performance.now()): boolean {
  if (allows && last.id !== id && now - last.at < NEXT_ASK_MS) return false;
  last = { id, at: now };
  return true;
}
