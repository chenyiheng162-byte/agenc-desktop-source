/** Amounts, written one way everywhere: "1.00 USDC", "0.0021 SOL". */
import { exactAmount, parseUsdc, USDC_MINT } from "../../../vendor/agenc-wallet/format.js";
import type { PaymentOutcome } from "../../../vendor/agenc-wallet/money-operations.js";
import type { Money } from "../../../vendor/agenc-wallet/types.js";
import type { Amount } from "./contract.js";

export const usdc = (units: string | bigint): Amount => ({ asset: "USDC", units: String(units) });
export const sol = (lamports: string | bigint): Amount => ({ asset: "SOL", units: String(lamports) });

/** The wallet service's own amount, in the currency it is in. */
export function amountOf(money: Money): Amount {
  if (money.mint == null) return sol(money.lamports);
  if (money.mint !== USDC_MINT || money.decimals !== 6) throw new Error("An amount in a currency AgenC does not know.");
  return usdc(money.units ?? money.lamports);
}

/** Never rounded. */
export function words(amount: Amount): string {
  return exactAmount(amount.asset === "USDC"
    ? { mint: USDC_MINT, decimals: 6, units: amount.units, lamports: amount.units, usdCents: null }
    : { lamports: amount.units, usdCents: null });
}

/** Refused on the chain, which costs its fee, or never taken by it. The wallet service names the fee only when one was spent. */
export const refusedWords = ({ actualFee }: PaymentOutcome): string => actualFee === undefined ? "The network did not take it. The money is where it was."
  : `The network refused it. The money is where it was, only the network cost of ${words(amountOf(actualFee))} was spent.`;

/** One sum per currency, USDC first. A currency that comes to zero is left out. */
export function sum(amounts: readonly Amount[]): Amount[] {
  return (["USDC", "SOL"] as const).flatMap(asset => {
    const units = amounts.filter(a => a.asset === asset).reduce((all, a) => all + BigInt(a.units), 0n);
    return units === 0n ? [] : [{ asset, units: units.toString() }];
  });
}

/** "1.00 USDC and 0.0021 SOL", or "nothing". */
export function sumWords(amounts: readonly Amount[]): string {
  return sum(amounts).map(words).join(" and ") || "nothing";
}

/**
 * SOL as a person reads it: four decimals at most, never more than there is, and never nothing where there is something. It is for
 * what a wallet has and for what something has cost. What a yes sends or pays stays exact, and so does every figure in `data`.
 */
export const shortSol = (text: string): string => text.replace(/\b(\d+)\.(\d{4})\d+(?= SOL\b)/g, (_, whole: string, part: string) =>
  whole === "0" && part === "0000" ? "less than 0.0001" : `${whole}.${part}`.replace(/\.?0+$/, ""));
/** Whole cents, never more than it is worth. Undefined: the price is not known, or it is less than a cent. */
export const worth = ({ usdCents }: Money): string | undefined => usdCents !== null && usdCents >= 1 ? `$${(Math.floor(usdCents) / 100).toFixed(2)}` : undefined;
/** What a purse has in SOL, for a person. */
export const solRead = ({ sol, solWorth }: { sol: string; solWorth?: string | undefined }): string => shortSol(sol) + (solWorth ? ` (about ${solWorth})` : "");

/** What a person or a bot typed, as USDC. Null when it is not a plain positive amount. */
export function readUsdc(text: string): Amount | null {
  const read = parseUsdc(text.trim().replace(/\s*USDC$/i, ""));
  return read && usdc(read.units);
}

/** The limits count in US cents, and a USDC reads like a dollar. */
export function centsWords(cents: number): string {
  return `${(Math.max(0, Math.round(cents)) / 100).toFixed(2)} USDC`;
}

/**
 * What the network kept for a job, from the exact change every one of its transactions made to the bot's wallet. The
 * price is not in it. Null before its first transaction is in the history.
 */
export function networkCost(rows: readonly { delta: string; kind: string }[], price?: Amount): Amount | null {
  if (!rows.some(row => row.kind === "job funding")) return null;
  const spent = -rows.reduce((all, row) => all + BigInt(row.delta), 0n) - (price?.asset === "SOL" ? BigInt(price.units) : 0n);
  return sol(spent > 0n ? spent : 0n);
}
