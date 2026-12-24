// What giving a job back does with the claim deposit, in plain words. The
// wallet's own notice names the moment in UTC ("at or before
// 2026-11-25T17:47:53.000Z") and the parties by address (real test 3): Market
// says the time in the person's own clock and the parties as who they are,
// with the addresses behind Details.
import { usdcReleaseTerms } from "../../../../shared/usdcWork.js";
import type { WorkerJobView } from "../../../../vendor/agenc-wallet/types.js";
import { whenWords } from "./JobTerms.js";

export interface ReleaseNotice {
  readonly text: string;
  /** The addresses the words stand for, for Details. Empty when there are none. */
  readonly details: readonly string[];
}

export function releaseNoticeWords(job: Pick<WorkerJobView, "releaseWindow" | "releaseBy" | "worker" | "deposit" | "depositDeferred">, now: number = Date.now()): ReleaseNotice | null {
  const window = job.releaseWindow;
  if (!window || job.releaseBy === null) return null;
  const lateToWorker = window.lateRecipient === job.worker;
  const late = lateToWorker ? "your agent" : "the buyer";
  const details = [`Your agent: ${job.worker}`, ...(lateToWorker ? [] : [`Buyer: ${window.lateRecipient}`])];
  if (BigInt(job.deposit.lamports) === 0n) return { text: "This job holds no deposit to pay out. Given back after its return window, it counts as if nothing had been delivered.", details: [] };
  if (job.deposit.mint) return { text: usdcReleaseTerms(job, seconds => whenWords(seconds * 1000, now)), details };
  if (window.phase === "early") {
    return {
      text: lateToWorker ? `Your agent gets its deposit back. Given back after ${whenWords(job.releaseBy * 1000, now)}, it counts as if nothing had been delivered.`
        : `Give it back by ${whenWords(job.releaseBy * 1000, now)}, and your agent gets its deposit back. After that ${late} gets it, as if nothing had been delivered.`,
      details,
    };
  }
  if (window.phase === "paused") {
    return {
      text: `Giving it back is paused until ${whenWords(window.resumeAt * 1000, now)}, so it cannot land on both sides of the window's end. After that, ${late} gets the deposit. Giving it back then counts as if nothing had been delivered.`,
      details,
    };
  }
  return { text: `The return window has ended, so ${late} gets the deposit. Giving it back now counts as if nothing had been delivered.`, details };
}
