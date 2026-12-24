import { receiptAmount } from "./market.js";
import { AGENT_RECORD, DEPOSIT, HELD_UNTIL_OVER } from "./workLabels.js";
import { formatUsd } from "../vendor/agenc-wallet/format.js";
import type { MethodResult } from "../vendor/agenc-wallet/protocol.js";
import type { Money, WorkerJobView, WorkerQuote } from "../vendor/agenc-wallet/types.js";

type Flow = WorkerQuote["flows"][number];
type Row = { label: string; amount: Money; flow?: Flow };
type Release = Pick<WorkerJobView, "releaseWindow" | "releaseBy" | "worker" | "deposit" | "depositDeferred">;
export type UsdcShortfall = NonNullable<MethodResult<"work.list">["shortOfUsdc"]>;

export function usdcDepositNote(short: UsdcShortfall): string {
  const jobs = short.jobs === 1 ? "1 open job" : `${short.jobs} open jobs`;
  return `This agent is short of USDC for ${jobs}. Add at least ${short.add} to cover one claim deposit. Keep SOL for rent and fees, then refresh the jobs.`;
}

/** Never round away a priority fee or the last few digits of a rent refund. */
export function workAmount(money: Money): string {
  const exact = receiptAmount(money);
  return money.mint || !money.usdCents ? exact : `${formatUsd(money.usdCents)} (${exact})`;
}

function positive(amount?: Money): amount is Money {
  return !!amount && /^[1-9]\d*$/.test(amount.units ?? amount.lamports);
}

const utc = (seconds: number) => new Date(seconds * 1000).toISOString();

/** The clock changes the beneficiary. A credit can still delay collection. */
export function usdcReleaseTerms(job: Release, date = utc): string {
  const window = job.releaseWindow;
  if (!window || job.releaseBy == null) return "";
  const late = window.lateRecipient === job.worker ? "your agent" : "the buyer";
  const counts = "counts as if nothing had been delivered.";
  if (!positive(job.deposit)) return `This job holds no deposit. Given back after its return window, it ${counts}`;
  if (window.phase === "paused") {
    return `Giving it back is paused until ${date(window.resumeAt)}. After that, the deposit is due to ${late}. Giving it back then ${counts}`;
  }
  const due = job.depositDeferred ? "a credit for the deposit" : "the deposit";
  if (window.phase === "early") {
    return `Give it back by ${date(job.releaseBy)}, and your agent is due ${due}. After that the deposit goes to ${late}, as if nothing had been delivered.`;
  }
  return `The return window has ended. ${window.lateRecipient === job.worker ? "Your agent" : "The buyer"} is due ${due}. Giving it back now ${counts}`;
}

function depositRecipient(job: WorkerJobView, action: WorkerQuote["action"]) {
  if (action === "submit") return job.worker;
  if (job.cleanup) return job.cleanupRecipient;
  if (job.depositReturns != null) return job.depositReturns ? job.worker : job.buyer;
  if (job.releaseWindow?.phase === "early") return job.worker;
  return job.releaseWindow?.lateRecipient;
}

/**
 * The open chat lines, the itemized rows and the answer all describe the same quote.
 * Only a named transfer or its corresponding field can explain a movement. In
 * particular, closing the buyer's ledger or vault is not a worker rent refund.
 */
export function usdcWork(quote: WorkerQuote, date = utc) {
  const { job, action, charge } = quote;
  if (!job.reward?.mint || job.contest) return null;
  const take = action === "claim";
  const rows: Row[] = (quote.flows ?? []).map(flow => ({ label: flow.label, amount: flow.amount, flow }));
  const lines: { label: string; amount: string }[] = [];
  const notes: string[] = [];
  function line(label: string, amount?: Money) {
    if (positive(amount)) lines.push({ label, amount: workAmount(amount) });
  }
  // Reuse a transfer in the breakdown. A retained reservation has no transfer.
  function item(label: string, row?: Row, fallback?: Money) {
    if (row) row.label = label;
    else if (positive(fallback)) rows.push({ label, amount: fallback });
    line(label, row?.amount ?? fallback);
  }
  const paid = (label: string) => rows.find(r => !r.amount.mint && r.flow?.from === job.worker && r.label === label);
  const back = (label: string) => rows.find(r => !r.amount.mint && r.flow?.to === job.worker && r.label === label);
  const deposit = rows.find(r => r.amount.mint === job.deposit.mint && r.label.startsWith("Claim deposit"));
  const principal = deposit?.amount ?? job.deposit;
  const deferred = positive(principal) && (job.depositDeferred || deposit?.label === "Claim deposit deferred");
  const recipient = !take && positive(principal) ? deposit?.flow?.to ?? depositRecipient(job, action) : undefined;

  line("Reward", job.reward);
  if (take) {
    const growth = paid("Token ledger rent");
    line("Your agent gets after fees", job.payout);
    item(DEPOSIT, deposit, job.deposit);
    item(HELD_UNTIL_OVER, paid("Claim rent"), job.rent);
    item(AGENT_RECORD, paid("Worker record rent") ?? paid("First worker record cost"), job.recordRent);
    item("Token ledger rent", growth, job.ledgerGrowth);
    if (positive(principal)) {
      notes.push("The daily amount covers SOL costs only. The USDC deposit is separate. It is due back on delivery or if you give the job back within the first hour. After that it can go to the buyer. A delayed payment becomes a credit.");
    }
    if (positive(growth?.amount ?? job.ledgerGrowth)) {
      notes.push("Your agent gets the ledger rent back when the deposit clears or when its credit is collected.");
    }
    if (positive(job.futureRent)) rows.push({ label: "Set aside for delivery rent", amount: job.futureRent });
    if (positive(job.feeReserve)) rows.push({ label: "Fee reserve including the claim fee", amount: job.feeReserve });
  } else {
    const payout = rows.find(r => r.amount.mint && r.flow?.to === job.worker && r.label.startsWith("Worker payout"));
    const payoutDeferred = payout?.label === "Worker payout deferred";
    if (payout) item(payoutDeferred ? "Payout credit for your agent" : "Payout to your agent", payout);
    const to = recipient === job.worker ? "your agent" : recipient === job.buyer ? "the buyer" : "the recipient";
    item(deferred ? `Deposit credit for ${to}` : `Deposit to ${to}`, deposit, job.deposit);
    item("Held for the job, back to your agent", back("Claim rent and remaining balance returned"));
    item("Ledger rent back to your agent", back("Token ledger rent returned"), job.ledgerRentReturned);
    item("Rent held with your agent's credit", undefined, job.ledgerRentDeferred);
    if (action === "release") notes.push(usdcReleaseTerms({ ...job, depositDeferred: deferred }, date));
    if (deferred && recipient === job.buyer) notes.push("The buyer can collect the credit later.");
    if (positive(job.ledgerRentDeferred)) notes.push("Your agent gets the held rent back when its credit is collected.");
    else if (payoutDeferred || (deferred && recipient !== job.buyer)) notes.push("The credit can be collected later.");
  }
  if (!paid("Network fee") && !paid("Estimated network fee") && positive(job.networkFee)) {
    rows.push({ label: "Estimated network fee", amount: job.networkFee });
  }
  line("SOL charged now", charge);
  const moves = take && positive(principal) ? `${receiptAmount(principal)} + ${receiptAmount(charge)}` : receiptAmount(charge);
  return { lines, rows, moves, note: notes.filter(Boolean).join(" "), deferred, recipient };
}
