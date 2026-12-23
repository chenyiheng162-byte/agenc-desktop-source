/**
 * What to do next with a job the bot holds, by the marketplace's clock. Pure.
 *
 * The rules of the marketplace (agenc-protocol, revision 9) behind the times here:
 * - A delivery is taken until the job's deadline. The first one brings the deposit back.
 * - A claim given back within its first hour brings the deposit back too. Later, the deposit goes to the buyer.
 * - Without either, the claim ends an hour after the deadline and the deposit goes to the buyer.
 * - Closing a claim always brings its rent back, so a job that is lost is closed soon, never left lying.
 * This computer sleeps when nobody uses it. So nothing here counts on being awake later: a job is meant to be handed in
 * or given back inside its first hour, and whatever a sleep used up is read from the clock, not from a timer.
 */

/** The marketplace gives the deposit back for a claim returned this soon (`CLAIM_RELEASE_WINDOW_SECS` in the program). */
export const FREE_RETURN_SECS = 3_600;
/** A send needs this long to land before a limit (`RELEASE_LANDING_MARGIN_SECS` in agenc-worker). */
export const LANDING_SECS = 120;
/** The bot's time ends this long before the free return does, so there is room to try the return again. */
export const GIVE_BACK_ROOM_SECS = 10 * 60;
/** The bot's time ends this long before the deadline (`CORRECTION_SUBMIT_MARGIN_SECS` in agenc-worker). */
export const SEND_ROOM_SECS = 5 * 60;

export interface HeldTimes {
  /** Unix seconds. The last moment a return brings the deposit back; null when the job cannot be given back. */
  releaseBy: number | null;
  /** Unix seconds, 0 for none. */
  deadline: number;
  /** Whether a deposit is still out. After a first delivery it is back, and changes risk nothing. */
  depositOut: boolean;
  /** The claim ran out. Only closing it is left. */
  expired: boolean;
}

export interface HeldFacts {
  times: HeldTimes;
  /** A checked result is ready to be handed in. */
  ready: boolean;
  /** The bot said it cannot do this job. */
  cannot: boolean;
}

export type HeldStep =
  /** The bot works on it, at most until `until` (unix seconds, null without an end). */
  | { do: "work"; until: number | null }
  | { do: "send" }
  | { do: "give_back"; depositReturns: boolean; why: "cannot" | "hour_over" | "deadline_near" | "deadline_over" }
  | { do: "close" };

/** Whether a return sent now still lands inside the claim's first hour. */
export function returnIsFree({ releaseBy }: Pick<HeldTimes, "releaseBy">, now: number): boolean {
  return releaseBy !== null && now + LANDING_SECS <= releaseBy;
}

/** When the bot has to be done, so that the job is handed in or given back without losing the deposit. */
export function finishBy(times: HeldTimes, now: number): number | null {
  const ends: number[] = [];
  if (times.deadline > 0) ends.push(times.deadline - SEND_ROOM_SECS);
  if (times.depositOut && times.releaseBy !== null && now < times.releaseBy - GIVE_BACK_ROOM_SECS) ends.push(times.releaseBy - GIVE_BACK_ROOM_SECS);
  return ends.length === 0 ? null : Math.min(...ends);
}

/** The next step with a held job at `now` (unix seconds, the marketplace's clock). */
export function heldStep({ times, ready, cannot }: HeldFacts, now: number): HeldStep {
  if (times.expired) return { do: "close" };
  const deadlineOver = times.deadline > 0 && now >= times.deadline;
  if (ready && !deadlineOver) return { do: "send" };
  const free = returnIsFree(times, now);
  const canReturn = times.releaseBy !== null;
  // Past the deadline nothing can be handed in. A return closes the claim now instead of an hour later.
  if (deadlineOver) return canReturn ? { do: "give_back", depositReturns: free || !times.depositOut, why: "deadline_over" } : { do: "work", until: null };
  // Costs nothing: at once.
  if (cannot && canReturn && (free || !times.depositOut)) return { do: "give_back", depositReturns: true, why: "cannot" };
  if (times.depositOut && free && now >= times.releaseBy! - GIVE_BACK_ROOM_SECS) return { do: "give_back", depositReturns: true, why: "hour_over" };
  if (times.deadline > 0 && now >= times.deadline - SEND_ROOM_SECS && canReturn && (free || !times.depositOut))
    return { do: "give_back", depositReturns: true, why: "deadline_near" };
  // The free hour went by, mostly in a sleep. The deposit now comes back only with a delivery, so the bot keeps trying
  // until the deadline itself: giving up earlier would cost the same.
  const end = finishBy(times, now);
  return { do: "work", until: end !== null && end > now ? end : times.deadline > 0 ? times.deadline : null };
}
