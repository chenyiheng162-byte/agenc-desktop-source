/**
 * Payments, told once. The wallet service notes a payment when it read the settlement. It counts here only when that
 * settlement is finalized on the chain. Never a balance, never a delivery.
 */
import type { ActivityView, JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { Amount, BotContext, BotEvent, BotModule } from "../contract.js";
import { shortId } from "../ids.js";
import { amountOf, words } from "../money.js";
import { paidBy, receiptOf, rowsOf } from "../receipt.js";
import { noticeOf } from "../store/notices.js";

/** The settlement of a job, from what the wallet service has: its activity, the job's own receipts, then the money history. */
async function signatureOf(ctx: BotContext, row: ActivityView, job: JobView | null): Promise<string | null> {
  const known = row.signature ?? paidBy(job);
  if (known) return known;
  const { rows } = await ctx.reader.call("wallet.moneyHistory", { jobId: row.jobId!, limit: 20 });
  return rows.find(change => change.kind === "settlement" && !change.failed)?.signature ?? null;
}

export interface Receipts {
  /** True while a payment is known and not final yet. */
  readonly open: boolean;
  look(ctx: BotContext): Promise<void>;
}

/** The id a job the bot did has in its events. The wallet service names such a job after its task, so nothing has to be read for it. */
const nameOf = (jobId: string) => {
  const task = /^earn_.+_([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(jobId)?.[1];
  return task ? shortId("job", task) : shortId("order", jobId);
};

/** Noted this long before the notes of this computer began, a payment was final by then. Nothing has to be read to know it. */
const SURELY_FINAL_MS = 10 * 60_000;
/** The network calls a payment final within seconds. In a block this much older it was final already. */
const FINAL_BY_THEN_MS = 60_000;
/** A payment whose transaction nobody names yet is asked for again after this, then each time after twice as long, up to six hours. */
const AGAIN_MS = 15_000, LONGEST_MS = 6 * 3_600_000;
/** Nearly every payment has its name within a minute. After this long nobody waits for it any more. */
const NAMED_WITHIN_MS = 10 * 60_000;
const BEGUN = "receipts:begun";

/**
 * What was told stands in this computer's notes, and a backup holds none of them. So on a new computer, or with notes that
 * are gone, every payment that was final when the notes began counts as told. One that became final later is told once.
 */
export function watchReceipts(known: readonly BotEvent[], whyPaid: NonNullable<BotModule["whyPaid"]> = () => undefined, depositBack: NonNullable<BotModule["depositBack"]> = () => undefined): Receipts {
  /** Notes from before this was written down began with their first line. */
  const earlier = known.find(event => event.key === BEGUN)?.at ?? known[0]?.at;
  // By job, because one job is settled once. The event's key holds the signature.
  const done = new Set(known.flatMap(event => event.type === "paid" ? [event.job] : event.type === "spent" ? [event.order] : []));
  /** Payments an earlier version wrote down before their job could be read: no task, no title. */
  const nameless = new Map(known.flatMap(event => event.type === "paid" && !event.task ? [[event.job, event.key] as const] : []));
  // A missing job must not keep an idle account polling quickly forever.
  let missing = new Map<string, number>();
  /** Payments nobody could name, by job. One look at such a job costs about twenty requests of the network. */
  const later = new Map<string, { since: number; ms: number; at: number }>();
  let open = false;
  return {
    get open() { return open; },
    async look(ctx) {
      const begun = earlier ?? ctx.events.add(BEGUN, { type: "run", what: "notes_begun" }).event.at;
      const { activity } = await ctx.reader.call("activity.list", { limit: 100 });
      const read = async (jobId: string) => (await ctx.wallet.call("jobs.get", { jobId }).catch(() => null))?.job ?? null;
      const retry = new Map<string, number>();
      let waiting = false;
      // The oldest first, so that they are told in their order.
      for (const row of [...activity].reverse()) {
        const earned = row.kind === "earned", paid = row.kind === "paid";
        if ((!earned && !paid) || !row.jobId || !row.amount || row.agentId !== ctx.agentId || row.ts < begun - SURELY_FINAL_MS) continue;
        const order = shortId("order", row.jobId), unnamed = earned ? nameless.get(order) : undefined;
        if (unnamed) {
          const job = await read(row.jobId);
          if (!job?.task) continue;
          // It was told already. Only what it was for is new.
          ctx.events.complete(unnamed, { job: shortId("job", job.task), task: job.task, title: job.title, from: job.listing ? "service" : "open" });
          nameless.delete(order);
          done.add(shortId("job", job.task));
          continue;
        }
        if (done.has(earned ? nameOf(row.jobId) : order) || done.has(order)) continue;
        const before = row.signature ? undefined : later.get(row.jobId);
        if (before && ctx.now() < before.at) {
          if (ctx.now() - before.since < NAMED_WITHIN_MS) waiting = true;
          continue;
        }
        const job = await read(row.jobId);
        // A paid event is permanent. Keep the task unresolved until the worker record is available.
        if (earned && !job?.task) {
          const attempts = (missing.get(row.jobId) ?? 0) + 1;
          retry.set(row.jobId, attempts);
          if (attempts <= 3) waiting = true;
          continue;
        }
        const id = earned && job?.task ? shortId("job", job.task) : order;
        if (done.has(id)) continue;
        const signature = await signatureOf(ctx, row, job);
        if (!signature) {
          const at = ctx.now(), since = before?.since ?? at, ms = before ? Math.min(before.ms * 2, LONGEST_MS) : AGAIN_MS;
          later.set(row.jobId, { since, ms, at: at + ms });
          if (at - since < NAMED_WITHIN_MS) waiting = true;
          continue;
        }
        const finality = await ctx.finality(signature);
        if (finality.state !== "finalized") { waiting = true; continue; }
        later.delete(row.jobId);
        if ((finality.at ?? row.ts) < begun - FINAL_BY_THEN_MS) { done.add(id); continue; }
        const amount: Amount = amountOf(row.amount);
        const title = job?.title ?? "", shared = (job?.contestEntries?.filter(({ status }) => status === "released").length ?? 0) > 1;
        // A contest that nobody decided pays several, each in a transaction of its own. No single one of them is the receipt of it.
        const receipt = shared ? undefined : receiptOf({ way: earned ? "Received" : "Paid", title, amount: words(amount), signature, at: finality.at, final: true, rows: await rowsOf(ctx, job), deposit: earned ? depositBack(ctx, id) : undefined, bot: ctx.bot });
        const common = { signature, slot: finality.slot, paidAt: finality.at, title, amount, ...(receipt && { receipt }) };
        const { event } = earned
          ? ctx.events.add("paid:" + signature, { type: "paid", ...common, job: id, task: job?.task ?? "", from: job?.listing ? "service" : "open", fee: null })
          : ctx.events.add("spent:" + signature, { type: "spent", ...common, order: id, ...(job?.task && { task: job.task }) });
        // Whoever heard before that it is paid by itself gets its receipt now, and the reason not once more.
        ctx.notices.add(noticeOf(event, paid ? whyPaid(ctx, row.jobId) : null)!);
        done.add(id);
      }
      missing = retry;
      open = waiting;
    },
  };
}
