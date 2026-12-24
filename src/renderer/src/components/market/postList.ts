import type { ApprovalView, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { MarketError, marketCall } from "../../market.js";
import { editBook, type PurchaseBook, type SavedForm } from "./marketDraftStore.js";
import type { QuotePress } from "./panelQuote.js";
import { hasSavedPurchase, postedAfterRefresh, validSavedForm } from "./purchaseJournal.js";
import {
  BAD_QUOTE, DEADLINE_PASSED, EXPIRED, balanceProblem, checkedCost, costsMore, postParams, sameReward, totals, usable,
  validCost, type PostCost,
} from "./postListQuote.js";

interface Purchase {
  id: string;
  jobId: string;
}

export interface PreparedPost extends SavedForm {
  cost: PostCost;
  /** Keep just the identifiers to reject a reused quote, never its authority to spend. */
  last: Purchase;
  posted?: boolean;
  problem?: string;
}

export interface SavedPosts {
  rows: PreparedPost[];
  /** A reservation outlives the 30-day text. Only a matching answer can clear it. */
  pending?: Purchase & { revision: string };
}

const STALE = "The list changed in another window. Check it again.";
const SAVE_FAILED = "Market could not save the list. Check Jobs before trying again.";
const STOPPED = "Posting stopped. Check the list again.";
const UNCERTAIN = "Posting not confirmed. Check the result before continuing.";
const PRICE = "The price changed. Check the new amounts and press again.";
const same = (a: SavedPosts, b: SavedPosts) => JSON.stringify(a) === JSON.stringify(b);
class ListError extends Error {}

/** Check the whole displayed list inside each serialized transaction. A
 * notification can arrive late or be missed entirely. Never replace a newer row. */
async function update(scope: string, expected?: SavedPosts, change?: (book: PurchaseBook, list: SavedPosts) => void) {
  try {
    const saved = await editBook(scope, book => {
      const list: SavedPosts = book.posts ?? { rows: [] };
      list.rows = list.rows.filter(row => validSavedForm("post", row) && row.fields.slots === "1" &&
        validCost(row.cost, !!row.fields.usdc) && (row.problem === undefined || typeof row.problem === "string") &&
        typeof row.last?.id === "string" && row.last.id && typeof row.last.jobId === "string" && row.last.jobId &&
        (row.posted === undefined || row.posted === true));
      if (new Set(list.rows.map(row => row.revision)).size !== list.rows.length) throw new ListError(SAVE_FAILED);
      if (expected && !same(expected, list)) throw new ListError(STALE);
      change?.(book, list);
      if (list.rows.length || list.pending) book.posts = list;
      else delete book.posts;
    });
    return { list: saved.posts ?? { rows: [] }, draft: saved.drafts.post, checks: saved.checks ?? [] };
  } catch (error) {
    throw error instanceof ListError ? error : new ListError(SAVE_FAILED);
  }
}

export async function readPosts(scope: string) {
  return (await update(scope)).list;
}

/** The form and row change in the same commit, in either direction. */
export function addPost(scope: string, shown: SavedPosts, revision: string | undefined, press: QuotePress) {
  return update(scope, shown, (book, list) => {
    const draft = book.drafts.post;
    if (book.pending || list.pending || !draft || !validSavedForm("post", draft) || draft.revision !== revision)
      throw new ListError("The form changed. Open it again.");
    if (!press.current()) throw new ListError(EXPIRED);
    let cost: PostCost;
    try { cost = checkedCost(draft.fields, press.quote); }
    catch { throw new ListError(BAD_QUOTE); }
    const last = { id: press.quote.id, jobId: press.quote.jobId };
    list.rows.push({ revision: draft.revision, fields: draft.fields, at: Date.now(), cost, last });
    delete book.drafts.post;
  });
}

export function editPost(scope: string, shown: SavedPosts, index: number) {
  return update(scope, shown, (book, list) => {
    if (book.pending || book.drafts.post) throw new ListError("Add or cancel the open request first.");
    const row = list.rows[index];
    if (!row || row.posted || list.pending?.revision === row.revision) throw new ListError(STALE);
    book.drafts.post = { revision: crypto.randomUUID(), at: Date.now(), fields: row.fields };
    list.rows.splice(index, 1);
  });
}

export function removePost(scope: string, shown: SavedPosts, index: number) {
  return update(scope, shown, (_book, list) => {
    if (list.pending?.revision === list.rows[index]?.revision) throw new ListError(UNCERTAIN);
    list.rows.splice(index, 1);
  });
}

/** A window crash releases the lock, never the purchase ID. Do not queue a
 * second press behind the first one or take over based on a timer. */
async function exclusive<T>(scope: string, run: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks) throw new ListError("Market could not lock this list.");
  return await navigator.locks.request("market.post:" + scope, { ifAvailable: true }, lock => {
    if (!lock) throw new ListError("Another window is posting this list.");
    return run();
  });
}

/** Move the uncertain purchase, including its ID, out of the editable list
 * in one commit. A late reply cannot touch a different row or decision. */
export function keepPost(scope: string, shown: SavedPosts) {
  return exclusive(scope, () => update(scope, shown, (book, list) => {
    const held = list.pending;
    if (!held) throw new ListError(STALE);
    const row = list.rows.find(item => item.revision === held.revision);
    const draft = row && { revision: row.revision, fields: row.fields, at: row.at };
    (book.checks ??= []).push({ id: held.id, jobId: held.jobId, slot: "post", at: Date.now(), draft });
    list.rows = list.rows.filter(item => item !== row);
    delete list.pending;
  }));
}

/**
 * Posted requests leave the list, their jobs are in Jobs. Only the wallet's own answer marked them as posted. Every other
 * row stays, the unconfirmed one too, and a list that some window is posting is left alone.
 */
export function takePosted(scope: string) {
  return exclusive(scope, async () => {
    let posted = 0;
    const { list } = await update(scope, undefined, (_book, saved) => {
      const left = saved.rows.filter(row => !row.posted);
      posted = saved.rows.length - left.length;
      saved.rows = left;
    });
    return { list, posted };
  });
}

function matches(purchase: Purchase, row: PreparedPost | undefined, job: JobView | undefined): job is JobView {
  return !!job && job.id === purchase.jobId && job.kind === "request" && job.role === "buying" && job.agentId === "" &&
    (!row || (job.request === row.fields.request.trim() && sameReward(job.price, row.cost)));
}

function confirmed(job: JobView) {
  if (job.publicationVerified === false) return false;
  if (job.status === "waiting") return job.publicationVerified === true;
  return ["working", "delivered", "changes_requested", "in_review", "paid"].includes(job.status);
}

/** Recovery is read-only at the wallet. A missing or still pending answer
 * cannot prove that a decision did not leave the previous window. */
export function checkPost(scope: string, shown: SavedPosts) {
  return exclusive(scope, async () => {
    const pending = shown.pending;
    if (!pending) throw new ListError(STALE);
    const result = await marketCall("approvals.outcome", { approvalId: pending.id }).catch(() => null);
    if (!result || (result.approval && (result.approval.id !== pending.id || result.approval.jobId !== pending.jobId)))
      throw new ListError(UNCERTAIN);
    const refreshed = postedAfterRefresh(result);
    const approved = result.status === "approved" || refreshed;
    const saved = await update(scope, shown, (_book, list) => {
      const row = list.rows.find(item => item.revision === pending.revision);
      if (!matches(pending, row, result.job)) throw new ListError(UNCERTAIN);
      if (result.job.status === "needs_approval" && (result.status === "expired" || result.status === "declined"))
        throw new ListError("This job still needs approval. Check Notifications.");
      if (approved && result.job.status === "failed")
        throw new ListError("Market reports a failure. Check Jobs before repeating this request.");
      if (approved && result.job.status === "refunded")
        throw new ListError("The reward was refunded. Check Jobs for the receipt.");
      if (approved && confirmed(result.job)) {
        if (row) {
          row.posted = true;
          if (refreshed) row.problem = "Posted on a new quote. Check Jobs for the amount.";
        }
      } else if ((result.status === "expired" || result.status === "declined") &&
          result.job.status === "declined" && !result.job.publicationVerified) {
        if (row) row.problem = "This request was not approved.";
      } else throw new ListError(UNCERTAIN);
      delete list.pending;
    });
    return { list: saved.list, approved };
  });
}

// The same definite refusals as purchaseJournal.confirm. All other errors
// after dispatch leave the purchase blocked.
function refusal(error: unknown) {
  if (!(error instanceof MarketError)) return;
  if (error.code === "NOT_ENOUGH_MONEY") return "The balance is too low.";
  if (error.code === "PRICE_CHANGED") return "The price changed. Check the list again.";
  if (error.code === "NOT_AVAILABLE") return "Market cannot post this request now.";
}

function quoteProblem(error: unknown) {
  if (error instanceof MarketError) return refusal(error) ?? "Market could not get a quote. Try again.";
  if (error instanceof Error && [EXPIRED, DEADLINE_PASSED].includes(error.message)) return error.message;
  return BAD_QUOTE;
}

function temporaryQuoteFailure(error: unknown) {
  return error instanceof MarketError && error.retryable !== false && (error.code === "NETWORK" || error.code === "BUSY");
}

// The wallet reports a refused read and the reads it holds back during its
// pause as NETWORK. Retry only the same read with the same idempotency key.
// Share one minute of waits across both passes, including a first-record refresh.
function batchQuoteReader(current: () => boolean, status: (text: string) => void) {
  let remaining = 60_000;
  return async (row: PreparedPost, position: number, count: number) => {
    const params = { ...postParams(row.fields), idempotencyKey: crypto.randomUUID() };
    for (let delay = 15_000; ; delay *= 2) {
      try {
        return await marketCall("wallet.quotePost", params);
      } catch (error) {
        if (!temporaryQuoteFailure(error) || delay > 30_000 || delay > remaining) throw error;
        if (!current()) throw new ListError(STOPPED);
        status(`Market is busy or offline. Retrying quote ${position} of ${count} in ${delay / 1000} seconds.`);
        const started = Date.now();
        await new Promise(resolve => setTimeout(resolve, delay));
        const elapsed = Date.now() - started;
        if (!current() || elapsed < 0 || elapsed > remaining) throw new ListError(STOPPED);
        remaining -= Math.max(delay, elapsed);
        if (params.deadline !== undefined && params.deadline * 1000 <= Date.now()) throw new Error(DEADLINE_PASSED);
        status("Checking prices and balance.");
      }
    }
  };
}

async function prepare(scope: string, rows: PreparedPost[], current: () => boolean, ids: Set<string>, jobs: Set<string>,
  readQuote: ReturnType<typeof batchQuoteReader>) {
  const quotes = new Map<string, ApprovalView>();
  const next: PreparedPost[] = [];
  let problem = "";
  for (const row of rows) {
    if (row.posted) { next.push(row); continue; }
    if (!current()) throw new ListError(STOPPED);
    try {
      const { approval } = await readQuote(row, next.length + 1, rows.length);
      if (!approval || ids.has(approval.id) || jobs.has(approval.jobId)) throw new Error(BAD_QUOTE);
      const cost = checkedCost(row.fields, approval);
      const higher = costsMore(cost, row.cost);
      if (higher) problem = PRICE;
      ids.add(approval.id);
      jobs.add(approval.jobId);
      quotes.set(row.revision, approval);
      const last = { id: approval.id, jobId: approval.jobId };
      next.push({ ...row, cost, last, problem: higher ? "Check the new price." : undefined });
    } catch (error) {
      if (error instanceof ListError) throw error;
      if (temporaryQuoteFailure(error)) {
        const problem = `Market could not get a quote for request ${next.length + 1}. Check your connection and try again later.`;
        next.push({ ...row, problem: "Market is busy or offline." });
        return { next: next.concat(rows.slice(next.length)), quotes, problem };
      }
      next.push({ ...row, problem: quoteProblem(error) });
      problem = "Check the requests marked above.";
    }
  }
  const need = totals(next.filter(row => !row.posted));
  if (!current()) throw new ListError(STOPPED);
  const balance = await marketCall("overview", { fresh: true }).catch(() => null);
  const issue = balance ? balanceProblem(scope, balance, need) : "Market could not check the balance.";
  if (issue) problem = issue;
  if ([...quotes.values()].some(q => !usable(q))) problem = EXPIRED;
  return { next, quotes, problem };
}

type Progress = (list: SavedPosts, posting?: string) => void;

export function postAll(scope: string, shown: SavedPosts, current: () => boolean, progress: Progress,
  status: (text: string) => void) {
  return exclusive(scope, async () => {
    if (shown.pending || !shown.rows.some(row => !row.posted)) throw new ListError(UNCERTAIN);
    const available = (book: PurchaseBook) => {
      if (book.pending) throw new ListError("Check the previous purchase first.");
    };
    await update(scope, shown, available);
    const ids = new Set(shown.rows.map(row => row.last.id));
    const jobs = new Set(shown.rows.map(row => row.last.jobId));
    let expected = shown;
    const readQuote = batchQuoteReader(current, status);
    const check = () => prepare(scope, expected.rows, current, ids, jobs, readQuote);
    const stop = async (rows: PreparedPost[], problem: string) => {
      const saved = await update(scope, expected, (_book, list) => { list.rows = rows; });
      progress(saved.list);
      return problem;
    };
    let { next: rows, quotes, problem } = await check();
    if (problem) return stop(rows, problem);

    // One immutable approval per row. Every row must fit its own cap and
    // both remaining currency totals. Refunds never fund the next request.
    const left = totals(shown.rows.filter(row => !row.posted));
    let first = true;
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!;
      if (row.posted) continue;
      const q = quotes.get(row.revision)!;
      const cost = row.cost;
      if (costsMore(cost, shown.rows[index]!.cost) || BigInt(cost.sol) > left.sol || BigInt(cost.usdc) > left.usdc)
        throw new ListError(PRICE);
      if (!current()) throw new ListError(STOPPED);
      const purchase = row.last;
      const held = await update(scope, expected, (book, list) => {
        available(book);
        if (book.checks?.some(check => check.id === purchase.id || check.jobId === purchase.jobId)) throw new ListError(UNCERTAIN);
        list.rows = [...rows];
        list.pending = { ...purchase, revision: row.revision };
      });
      progress(held.list, row.revision);

      // The strict commit can outlast the quote. Up to this point it is safe
      // to release the ID without a wallet answer, since no call has left.
      let result: PreparedPost | undefined;
      const expired = expected === shown ? [...quotes.values()].some(quote => !usable(quote)) : !usable(q);
      if (!current() || expired) {
        result = { ...row, problem: expired ? EXPIRED : STOPPED };
      } else {
        try {
          const { job } = await marketCall("approvals.decide", { approvalId: purchase.id, approve: true });
          if (matches(purchase, row, job) && confirmed(job)) result = { ...row, posted: true };
        } catch (error) {
          if (error instanceof MarketError && error.code === "NOT_ENOUGH_MONEY" && await hasSavedPurchase(purchase.jobId))
            return "The balance is too low. Check Notifications and Jobs before posting again.";
          const reason = refusal(error);
          if (reason) result = { ...row, problem: reason };
        }
      }
      if (!result) return UNCERTAIN;
      // Record this one answer even if another window edited a later row.
      // Such an edit ends this press before another purchase can start.
      const saved = await update(scope, undefined, (_book, list) => {
        if (list.pending?.id !== purchase.id || list.pending.revision !== row.revision) throw new ListError(STALE);
        const at = list.rows.findIndex(post => post.revision === row.revision);
        if (at >= 0) list.rows[at] = result;
        delete list.pending;
      });
      progress(saved.list);
      rows[index] = result;
      if (!same(saved.list, { rows })) throw new ListError(STALE);
      if (!result.posted) return result.problem!;
      left.sol -= BigInt(cost.sol);
      left.usdc -= BigInt(cost.usdc);
      expected = saved.list;
      // Every initial quote can include the same one-time posting record.
      // Its creation makes the remaining quotes invalid, even at a stable rate.
      if (first && q.firstRecordRent && rows.some(post => !post.posted)) {
        const previous = quotes;
        ({ next: rows, quotes, problem } = await check());
        if (problem) return stop(rows, problem);
        for (const [revision, quote] of quotes) {
          // A cheaper replacement cannot extend the original press.
          quotes.set(revision, { ...quote, expiresAt: Math.min(quote.expiresAt, previous.get(revision)!.expiresAt) });
        }
      }
      first = false;
    }
    return ""; // How many are posted stands above Hire, with the way to Jobs.
  });
}
