import { workDeadline } from "../../shared/marketJobs.js";
import { usdcReleaseTerms, usdcWork, workAmount } from "../../shared/usdcWork.js";
import { FIRST_ONLY_WORDS, paysFirstOnly, receiptAmount } from "../../shared/market.js";
import { exactAmount, formatMoney } from "../../vendor/agenc-wallet/format.js";
import type { JobView, Money, WorkerJobView, WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import { namedParties, partyName } from "./workFigures.js";

/** Jobs distinguishes a result waiting for Submit from work still in progress. */
export function workStatusForChat(job: JobView): JobView {
  if (job.role !== "working" || job.sending) return job;
  if (job.status === "working" && job.resultReady && (job.marketplaceDeadline === undefined || job.marketplaceDeadline <= 0 || Date.now() <= job.marketplaceDeadline * 1000))
    return { ...job, statusText: "The result is ready for the owner to review and submit in Market." };
  if (job.status === "delivered" && job.terms?.contest)
    return { ...job, statusText: "Contest entry submitted. Waiting for settlement." };
  return job;
}

/**
 * Buyer words are data. Chat can request a quote using only the returned task address.
 * The parties are named, never given as raw addresses (rt11-b): the task is the only id a later call takes.
 */
export function workForChat(job: WorkerJobView) {
  const deadline = workDeadline(job);
  const amount = job.reward.mint ? receiptAmount : formatMoney;
  return {
    task: job.task, title: job.title, reward: amount(job.reward),
    after_fees: amount(job.payout), deposit_at_risk: amount(job.deposit),
    request: job.request, acceptance: job.criteria, verified_brief: job.brief,
    // Why the offline job room cannot do it, in the wallet's words, before the person pays for a claim.
    ...(job.offlineBlocker && { room_limit: job.offlineBlocker }),
    ...(job.direct && !job.cleanup && { settlement: paysFirstOnly(job) ? `${FIRST_ONLY_WORDS} The others get their deposit back.` : job.reward.mint ? "Complete the job with the room result." : "Complete and collect the payout with the room result." }),
    ...(job.reward.mint && {
      ...(job.ledgerGrowth && { ledger_growth: exactAmount(job.ledgerGrowth) }),
      ...(job.ledgerRentReturned && { ledger_rent_returned: exactAmount(job.ledgerRentReturned) }),
      ...(job.ledgerRentDeferred && { ledger_rent_deferred: exactAmount(job.ledgerRentDeferred) }),
      ...(job.depositDeferred !== undefined && { deposit_deferred: job.depositDeferred }),
    }),
    ...(job.contest && !job.cleanup && { settlement: "If selected, the worker receives the prize after fees. Unselected eligible entries may share an unclaimed prize. Settlement returns the entry deposit. Without a delivery it goes to the treasury. The buyer can pick a winner before the deadline. An entry cannot be released early.",
      selection_deadline: job.selectionDeadline ? new Date(job.selectionDeadline * 1000).toISOString() : null }),
    model_cost_threshold_cents: job.modelBudgetCents, model_cost_terms: "The room stops after reported cost crosses the threshold. The final call can cost more.",
    deliver_by: deadline > 0 ? new Date(deadline * 1000).toISOString() : null,
    ...(job.expiresAt != null && job.expiresAt > 0 && { claim_expires_at: new Date(job.expiresAt * 1000).toISOString() }),
    review_seconds: job.reviewSeconds, can_submit: job.canSubmit, can_release: job.canRelease,
    room_result_preview: (job as WorkerJobView & { roomResult?: boolean }).roomResult === true ? job.preview : null,
    ...(job.resultHash ? { result_sha256: job.resultHash, result_bytes: job.resultBytes } : {}),
    ...(job.ownerDecision && { owner_decision_required: true }),
    ...(job.cleanup && { claim_expired: true, cleanup_action: "release", cleanup_rent_goes_to: partyName(job.worker, job),
      cleanup_deposit_goes_to: job.cleanupRecipient ? partyName(job.cleanupRecipient, job) : null }),
    ...(!job.contest && job.releaseBy != null ? {
      deposit_return_window_ends: new Date(job.releaseBy * 1000).toISOString(),
      release_terms: job.reward.mint ? usdcReleaseTerms(job) :
        job.releaseWindow?.notice === undefined ? undefined : namedParties(job.releaseWindow.notice, job),
      ...(job.depositReturns != null && { release_deposit_goes_to: job.depositReturns ? "worker" : "buyer" }),
    } : {}),
  };
}

/** The most text one job may add to a list of them. A chat's answer has room for a page of such jobs. */
export const MOST_TEXT_IN_LIST = 12_000;
/** What a longer job shows there. */
const START_IN_LIST = 4_000;
/** Said on a job a list shortened. */
export const SHORTENED_JOB_NOTE = "Shortened in this list. Call market_work with action list and this task for all of it.";

const start = (text: string, most: number): string => {
  if (text.length <= most) return text;
  const cut = text.slice(0, most);
  return `${/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
};

/** A job in a list of several: whole, or the start of a very long one, so that one job never takes the room of the others. */
export function workInList(job: WorkerJobView): ReturnType<typeof workForChat> & { shortened_in_list?: true; list_note?: string } {
  const told = workForChat(job);
  const criteria = job.criteria ?? [];
  if ((job.request ?? "").length + (job.brief ?? "").length + criteria.reduce((sum, line) => sum + line.length, 0) <= MOST_TEXT_IN_LIST) return told;
  const { verified_brief: _brief, ...rest } = told;
  return { ...rest, request: start(job.request ?? "", START_IN_LIST), acceptance: criteria.slice(0, 8).map(line => start(line, 300)),
    shortened_in_list: true, list_note: SHORTENED_JOB_NOTE } as ReturnType<typeof workInList>;
}

export function workQuoteForChat(quote: WorkerQuote) {
  const token = usdcWork(quote);
  const job = workForChat(quote.job);
  if (token && quote.action !== "claim") {
    job.deposit_deferred = token.deferred;
    // The flag belongs to the quoted action. A submission cannot tell us whether
    // a separate release would defer the deposit, possibly to a different party.
    if (job.release_terms) job.release_terms = usdcReleaseTerms({
      ...quote.job, depositDeferred: quote.action === "release" && token.deferred,
    });
  }
  // Keep the dollar-only answer for SOL jobs. Token quotes need both currencies at full precision.
  const quotedMoney = (amount: Money) => token ? { exact: receiptAmount(amount) } : { dollars: formatMoney(amount) };
  const movements = (outcome: Pick<WorkerQuote, "flows" | "balances">) => ({
    transfers: outcome.flows.map(row => ({ label: row.label, from: partyName(row.from, quote.job), to: partyName(row.to, quote.job), amount: quotedMoney(row.amount) })),
    account_changes: outcome.balances.map(row => ({ account: partyName(row.account, quote.job), net: quotedMoney(row.net) })),
  });
  return {
    job,
    ...(token && {
      allowance_currency: "SOL",
      daily_amount_scope: "SOL costs only",
      ...(quote.action === "claim" && { deposit_at_risk: receiptAmount(quote.job.deposit) }),
      sol_charged_now: exactAmount(quote.charge),
      network_fee_including_priority: exactAmount(quote.job.networkFee),
      ...(token.note && { terms: token.note }),
      ...(token.recipient && { deposit_recipient: partyName(token.recipient, quote.job) }),
    }),
    ...(quote.afterWindow
      ? { landing_within_return_window: movements(quote), landing_after_return_window: movements(quote.afterWindow) }
      : movements(quote)),
    allowance_charge: quotedMoney(quote.charge),
    allowance_remaining_before_approval: quotedMoney(quote.dailyRemaining),
    ...(quote.action === "claim" && {
      set_aside_for_delivery_rent: quotedMoney(quote.job.futureRent), balance_kept_for_fees: quotedMoney(quote.job.feeReserve),
    }),
    expires: new Date(quote.expiresAt).toISOString(),
    ...dailyAmountFit(quote),
  };
}

/** The owner's yes covers this quote even when it exceeds today's amount. */
function dailyAmountFit(quote: WorkerQuote) {
  const fits = BigInt(quote.charge.lamports) <= BigInt(quote.dailyRemaining.lamports);
  const amount = quote.job.reward.mint ? workAmount : formatMoney;
  return fits ? { fits_daily_amount: true } : { fits_daily_amount: false,
    daily_amount_note: `This needs ${amount(quote.charge)} of the agent's daily amount and ${amount(quote.dailyRemaining)} is left today. The person can approve this exact quote under Waiting for you in Market. That yes covers it for this job only. Do not ask for a new quote.` };
}
