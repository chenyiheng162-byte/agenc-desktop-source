/** Amounts, written one way everywhere: "1.00 USDC", "0.0021 SOL". */
import { exactAmount, parseUsdc, USDC_MINT } from "../../../vendor/agenc-wallet/format.js";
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
