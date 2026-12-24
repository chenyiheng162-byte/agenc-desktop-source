/** The two lines above every page: whether the wallet can be reached, and what is at risk now and at most. */
import { setTimeout as delay } from "node:timers/promises";
import type { BotStatus, LimitsView } from "../contract.js";
import { centsWords } from "../money.js";
import { why, type App } from "./app.js";
import type { Status } from "./pages.js";

/** What is at risk now and at most, for the line that is always in view. Null while nobody knows: the wallet service has still to start. */
export function riskWords(limits: LimitsView | null, purse: BotStatus["purse"]): string | null {
  if (limits === null) return null;
  const held = purse === null ? null : [purse.heldUsdc, purse.heldSol].filter((amount) => !/^0(\.0+)? /.test(amount)).join(" and ") || "nothing";
  if (limits.state === "on" && limits.limits !== null && limits.left !== null) {
    const { work, buy } = limits.limits;
    const most = (work?.totalCents ?? 0) + (buy?.totalCents ?? 0);
    const now = (work ? work.totalCents - limits.left.riskCents : 0) + (buy ? buy.totalCents - limits.left.spendCents : 0);
    return `At risk now ${centsWords(now)} of ${centsWords(most)}`;
  }
  return held === null ? "Limits are off." : `At risk now: ${held}. Limits off.`;
}

export const barOf = (now: BotStatus): Status => ({ wallet: now.offline ? "offline" : "saved", risk: riskWords(now.limits, now.purse), canStop: true });

/** Read what the bar shows. The old one stays when nobody answers. */
export async function refreshStatus(app: App): Promise<BotStatus | null> {
  try {
    const now = await app.talk.ask("status", {});
    app.status = barOf(now);
    return now;
  } catch (error) {
    why(app, error);
    return null;
  }
}

/** The person waits for the answer to a yes, not for the bar. */
const PATIENCE_MS = 2_500;

/** After every yes and every change: the next page starts with a bar that is true. A slow one is drawn when it comes. */
export async function afterChange(app: App): Promise<void> {
  const fresh = refreshStatus(app).then(() => app.ui.refresh());
  await Promise.race([fresh, delay(PATIENCE_MS)]);
}
