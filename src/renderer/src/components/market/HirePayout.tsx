import type { HirePayoutQuote } from "../../../../vendor/agenc-wallet/hire-quote.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { exactSol } from "./DollarsFirst.js";

/** Whether somebody besides the provider and the marketplace gets a part of the price. */
export function operatorPart(quote: HirePayoutQuote | undefined): Money | null {
  return quote?.operator && quote.operatorFeeBps > 0 ? quote.operatorFee : null;
}

/**
 * Who gets what of a hire's price, to the last unit, and which version of the listing it is. The quote says the price, the
 * marketplace's share and an operator's in its own lines. This stands behind its Details.
 */
export function HirePayout({ quote }: { quote: HirePayoutQuote }) {
  const operator = operatorPart(quote);
  const rows: readonly (readonly [string, Money])[] = [
    ["Exact price", quote.price],
    [`Marketplace share, at most (${quote.marketplaceFeeBps / 100}%)`, quote.maximumMarketplaceFee],
    ...(operator ? [[`Operator share (${quote.operatorFeeBps / 100}%)`, operator] as const] : []),
    ["Seller keeps at least", quote.minimumSellerNet],
    // A USDC share that cannot be paid waits as the operator's credit. A SOL one goes to the seller.
    ...(operator && !quote.price.mint ? [["If the operator cannot be paid, the seller keeps at least", quote.minimumSellerNetIfOperatorCannotReceive] as const] : []),
  ];
  return <>
    <p>Listing version {quote.listingVersion}</p>
    {rows.map(([label, amount]) => <p key={label}>{label} <span data-market-exact-amount="" data-lamports={amount.lamports}>{exactSol(amount)}</span></p>)}
    {operator && quote.price.mint && <p>If the operator cannot be paid, it gets a USDC credit. The seller&apos;s share stays the same.</p>}
    {quote.operator && <p>Operator <code style={{ overflowWrap: "anywhere" }}>{quote.operator}</code></p>}
  </>;
}
