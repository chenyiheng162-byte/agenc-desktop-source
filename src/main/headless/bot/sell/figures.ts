/** The wallet service's quote for a service, as the owner sees it before the yes. */
import type { EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Amount, type Quote } from "../contract.js";
import { amountOf, sol, sum, sumWords, usdc, words } from "../money.js";
import { inChat, moneyComesIn } from "../words.js";
import { fingerprint, hoursWords, placesWords, priceOf, publicText, type ServiceTerms } from "./terms.js";

const units = (money: Money | null | undefined) => BigInt(money?.units ?? money?.lamports ?? "0");
/** The most one transaction costs, with the wallet service's highest extra for a busy network (agenc-wallet, priority-fee.ts). */
export const MOST_FEE = 55_000n;
/** `usdcAvailable` and its kind. A quote without them is not one for a service in USDC. */
const need = <T>(value: T | null | undefined): T => {
  if (value == null) throw new BotFailure("failed", "The wallet service gave figures AgenC does not know. Nothing was asked.");
  return value;
};

export interface Figures {
  /** The deposit for one order, back with the delivery. */
  deposit: Amount;
  minimum?: Amount;
  /** Paid with this yes and never coming back: the place on the marketplace, the safety check of the text, the network. */
  cost: Amount;
  /** Locked with this yes as the marketplace's deposit for taking jobs at all. */
  locked: Amount;
  /** Stays in the bot's wallet, for the records and fees of the orders. */
  ready: Amount;
  /** What the bot's wallet lacks. Empty: it is enough. */
  missing: Amount[];
  purse: Amount[];
  keeps: Amount | null;
  share: Amount | null;
}

export function figuresOf(quote: EarnFundingQuote): Figures {
  const seller = need(quote.sellerFunding);
  const deposits = units(need(seller.usdcDeposits)), has = units(need(seller.usdcAvailable));
  // Each offered service holds one order, and the wallet service sums them all. This service's own part is at most this.
  const quoted = need(quote.offerPrice);
  const price = units(quoted);
  const minimum = quote.serviceAdmission?.minimumPriceLamports;
  if (quote.serviceAdmission !== undefined) {
    if (amountOf(quoted).asset !== "USDC" || typeof minimum !== "string" || !/^[1-9]\d{0,19}$/.test(minimum))
      throw new BotFailure("failed", "The wallet service gave an invalid service minimum. Nothing was asked.");
    if (price < BigInt(minimum))
      throw new BotFailure("bad_input", "The minimum service price is " + words(usdc(minimum)) +
        ". Raise the price by " + words(usdc(BigInt(minimum) - price)) + ".", "now");
  }
  const floor = deposits < 300_000n ? deposits : 300_000n;
  const deposit = price / 10n > floor ? price / 10n : floor;
  const cost = [seller.listingRent, seller.moderationRent, seller.setupFees, seller.registrationRent, seller.usdcAccountRent]
    .reduce((all, part) => all + units(part), 0n);
  const locked = units(seller.lockedStake);
  const short = units(quote.requiredBalance) - units(quote.agentBalance);
  return {
    ...(minimum && { minimum: usdc(minimum) }),
    deposit: usdc(deposit), cost: sol(cost), locked: sol(locked),
    ready: sol(units(quote.requiredBalance) - cost - locked),
    missing: sum([usdc(deposits > has ? deposits - has : 0n), sol(short > 0n ? short : 0n)]),
    purse: [usdc(has), amountOf(quote.agentBalance)],
    keeps: quote.proceeds?.sellerNet ? amountOf(quote.proceeds.sellerNet) : null,
    share: quote.proceeds?.marketFee ? amountOf(quote.proceeds.marketFee) : null,
  };
}

export type Step = "offer" | "change" | "back";
/**
 * Names one decision by its terms and its figures, for the request and for the quote alike. The cost has a network fee in it for
 * every other service that is off offer in that moment. In the chat a yes counts for nothing above the most that was told
 * (background/chat.ts), so the cost is held there and not here: nobody is asked twice for such a fee.
 */
export const decisionOf = (step: Step, terms: ServiceTerms, { deposit, cost, locked }: Pick<Figures, "deposit"> & Partial<Figures>) =>
  fingerprint(step, terms, [deposit.units, ...(inChat() || !cost || !locked ? [] : [cost.units, locked.units])]);

export const missingWords = (missing: readonly Amount[]) =>
  `The bot's wallet needs ${sumWords(missing)} more for this. ${moneyComesIn()}`;

/** What changes, side by side. An unchanged line is left out. */
function changes(from: ServiceTerms, to: ServiceTerms): Quote["lines"] {
  const rows: [string, string, string][] = [
    ["Price", words(priceOf(from)), words(priceOf(to))],
    ["Time to deliver", hoursWords(from.hours), hoursWords(to.hours)],
    ["Orders", placesWords(from.places), placesWords(to.places)],
  ];
  const lines = rows.filter(([, a, b]) => a !== b).map(([label, a, b]) => ({ label, value: `${b} (was ${a})` }));
  if (publicText(from) !== publicText(to)) lines.push({ label: "Text", value: "New words, checked again by the marketplace. See below." });
  return lines;
}

/** The text under a quote of this module is the bot's own, and public. */
export const BY_BOT = { textBy: "bot" as const };

const HEADING: Record<Step, (name: string) => string> = {
  offer: name => `Offer the service "${name}"`, change: name => `Change the service "${name}"`, back: name => `Put the service "${name}" back on offer`,
};

export function serviceQuote(step: Step, quote: EarnFundingQuote, terms: ServiceTerms, before: ServiceTerms | null): Quote {
  const f = figuresOf(quote);
  if (f.missing.length) throw new BotFailure("low_money", missingWords(f.missing), "later", { missing: f.missing });
  const changed = before ? changes(before, terms) : [];
  const now = sum([f.cost, f.locked]);
  const lines: Quote["lines"] = [
    ...changed,
    { label: "Buyers pay", value: `${words(priceOf(terms))} for each order` },
    ...(f.minimum ? [{ label: "Minimum service price", value: words(f.minimum) }] : []),
    ...(f.keeps && f.share ? [{ label: "The bot gets", value: `${words(f.keeps)}, after ${words(f.share)} for the marketplace` }] : []),
    // Public like the text below it. The yes to a new service is the only one that decides it.
    ...(before ? [] : [{ label: "Category", value: `${terms.category}, cannot change later` }]),
    // The bot may have chosen the time of a new one itself, and it is a promise. So the chat says what it costs to miss it.
    ...(before && before.hours !== terms.hours ? [] : [{ label: "Time to deliver", value: inChat() && !before ? `${hoursWords(terms.hours)} from the order, else the deposit goes to the buyer` : `${hoursWords(terms.hours)}, counted from the order` }]),
    { label: "On offer", value: "only while a bot waits for orders" },
    ...(before && before.places !== terms.places ? [] : [{ label: "Orders", value: placesWords(terms.places) }]),
    { label: "On and off", value: `up to ${words(sol(MOST_FEE))} for the network each time` },
    { label: "Deposit", value: `${words(f.deposit)} for each order, back with the delivery` },
    { label: "Paid now", value: `${words(f.cost)}, does not come back` },
    ...(f.locked.units === "0" ? [] : [{ label: "Locked now", value: `${words(f.locked)}, the marketplace's deposit for taking jobs` }]),
    { label: "Kept ready", value: `${words(f.ready)} in the bot's wallet for its orders` },
    { label: "Bot's wallet", value: f.purse.map(words).join(" and ") },
  ];
  return {
    quoteId: quote.quoteId, expiresAt: quote.expiresAt,
    heading: HEADING[step](terms.name), lines, text: publicText(terms), ...BY_BOT, total: sumWords(now), costs: now, paidBy: "bot",
    ...(!before && { warning: "Everybody can read the text below and order this service." }),
    fingerprint: decisionOf(step, terms, f),
  };
}
