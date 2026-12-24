/**
 * What a person gets after a payment: one fact a line. Every figure is from the settled transaction or from the wallet service's
 * own record of it. What is not known is left out, never guessed, and nothing is worked out from a percentage.
 */
import type { HistoryRow, UsdcMovement } from "../../../vendor/agenc-wallet/money-operations.js";
import type { JobView } from "../../../vendor/agenc-wallet/types.js";
import type { Amount, BotContext } from "./contract.js";
import { amountOf, sol, sum, words } from "./money.js";
import { quoted } from "./words.js";
import { bytesOf, LINK } from "./work/link.js";

export interface Payment {
  /** The first two are for a job. */
  readonly way: "Paid" | "Received" | "Sent" | "Back";
  readonly title: string;
  /** In words. */
  readonly amount: string;
  readonly signature: string;
  /** When the network took it. */
  readonly at: number | null;
  readonly final: boolean;
  /** What the wallet service has of this job, or of this transaction. */
  readonly rows: readonly HistoryRow[];
  /** What the bot's own notes say came back with the delivery. The rows can have that transaction later than the pay. */
  readonly deposit?: Amount | undefined;
  /** Whose receipt it is: the bot's wallet. */
  readonly bot: string;
}

/** The lines are for the person, and a model that was told to be short would make one sentence of them. Nothing here knows their time zone, and the model often does. */
export const AS_IT_STANDS = "Show the person this receipt as it stands, below one short sentence of yours: every line on a line of its own, and the links. Only the time may be in their own time zone, when you know it. It is theirs, so do not sum it up.";

/** "Dec 23, 2026, 18:42 UTC". */
const at = (ms: number): string => `${new Date(ms).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}, ${new Date(ms).toISOString().slice(11, 16)} UTC`;

export function receiptOf({ way, title, amount, signature, at: when, final, rows, deposit: noted, bot }: Payment): string {
  const row = rows.find(change => change.signature === signature && change.account === bot && !change.failed), legs = row?.usdcMovements ?? [];
  const of = (...kinds: UsdcMovement["kind"][]): Amount | undefined => sum(legs.filter(({ kind }) => kinds.includes(kind)).map(leg => amountOf(leg.amount)))[0];
  const seller = of("reward"), fee = of("marketplace fee"), others = of("operator fee", "referrer fee"), price = seller && of("reward", "marketplace fee", "operator fee", "referrer fee");
  // A deposit that came back with the delivery belongs to this job. Whoever took an order and did not deliver loses it to the buyer.
  const back = rows.flatMap(change => change.failed ? [] : change.usdcMovements ?? []).filter(leg => leg.kind === (way === "Back" ? "deposit award" : "deposit return") && leg.recipient === bot);
  const [deposit] = back.length ? sum(back.filter(leg => !leg.deferred).map(leg => amountOf(leg.amount))) : sum(noted ? [noted] : []);
  const share = price && fee && BigInt(fee.units) * 100n % BigInt(price.units) === 0n ? ` (${BigInt(fee.units) * 100n / BigInt(price.units)}%)` : "";
  // The first USDC of an address opens its account, and whoever sends it pays for that.
  const opened = way === "Sent" && row?.tokenDelta ? -BigInt(row.delta) - BigInt(row.payerFee) : 0n;
  const network = row && BigInt(row.payerFee) > 0n && words(sol(row.payerFee)) + (opened > 0n ? `, and ${words(sol(opened))} because this address never had USDC` : ""), named = bytesOf(signature) === 64;
  const lines: [string, string | undefined | null | false][] = [
    [way, amount],
    ["Price", way === "Received" && price && words(price) !== amount && words(price)],
    ["To the seller", way === "Paid" && seller && words(seller)],
    [`AgenC fee${share}`, fee && words(fee)],
    ["Other fees", others && words(others)],
    [way === "Back" ? "Deposit of the worker" : "Deposit back", way !== "Paid" && deposit && words(deposit)],
    ["Network fee", network],
    ["Status", `${final ? "final" : "confirmed"} on Solana`],
    ["When", when !== null && at(when)],
    ["Transaction", named && `[Solana transaction](https://explorer.solana.com/tx/${signature})`],
    // The page is the one of the payment itself. What could not be paid in then came later, in a transaction of its own.
    ["Share", named && (way === "Paid" || way === "Received") && !of("credit collected") && `[receipt page](https://agenc.ag/receipt/${signature})`],
  ];
  // These lines go to the person as they stand, and the title can be somebody else's. The only links in here are the two above.
  return [`Receipt for ${quoted(title).replace(LINK, "(link)").replace(/[[\]]/g, "")}`, ...lines.flatMap(([label, value]) => value ? [`${label}: ${value}`] : [])].join("\n");
}

/** The transaction that paid a job, as far as the job itself names it. */
export const paidBy = (job: JobView | null): string | null => job?.usdcReceipts?.find(({ usdcMovements }) => usdcMovements?.some(({ kind }) => kind === "reward"))?.signature
  ?? /\/receipt\/([1-9A-HJ-NP-Za-km-z]{80,90})$/.exec(job?.receiptUrl ?? "")?.[1] ?? null;

/** What the wallet service has of a job in its own notes. Nothing is asked of the network for it. */
export async function rowsOf(ctx: BotContext, job: JobView | null): Promise<readonly HistoryRow[]> {
  if (!job) return [];
  return job.usdcReceipts ?? (await ctx.reader.call("wallet.moneyHistory", { jobId: job.id, limit: 20, kept: true }).catch(() => null))?.rows ?? [];
}
