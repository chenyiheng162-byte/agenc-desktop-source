import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { EarnFundingQuote } from "../src/vendor/agenc-wallet/types.js";
import { DEFAULT_SELLER_TERMS } from "../src/vendor/agenc-wallet/seller-terms.js";
import { FundingFigures, SellerDetails } from "../src/renderer/src/components/market/SellerQuote.js";
import { atPriceRate } from "../src/renderer/src/components/market/sellerAmounts.js";
import { minimumPayText } from "../src/shared/market.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { SupplierSettings } from "../src/renderer/src/components/market/SellerRoomFields.js";
import { shortOfferCard } from "../src/renderer/src/components/market/chatCardWords.js";
import { offerFigures } from "../src/main/market/answerFigures.js";

const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });
// $100 a SOL: 3,000,000 lamports is $0.30.
const price = money("3000000", 30);

const usdc = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
it("names the two open work floors without converting USDC through SOL", () => {
  expect(minimumPayText(123)).toBe("Takes no open job that pays less than $1.23 in SOL or 1.23 USDC.");
});

it("offers only removal of older supplier terms on USDC and keeps their cap in SOL", () => {
  const childPolicy = { allowedListings: ["Supplier"], maxDebitLamports: "10000000", returnBeforeSecs: 60,
    reviewWindowSecs: 5, sharing: "public-brief" as const };
  const details = renderToStaticMarkup(createElement(SellerDetails, { terms: { childPolicy }, price: usdc("1000001") }));
  expect(details).toContain("0.01 SOL");
  expect(details).not.toContain("10 USDC");
  const fields = (token: boolean) => renderToStaticMarkup(createElement(SupplierSettings,
    { editor: { childPolicy, setChildPolicy() {} }, disabled: false, seller: "Agent", usdc: token } as never));
  expect(fields(true)).toContain("Remove supplier terms");
  expect(fields(true)).not.toContain("buy one part of a job");
  expect(fields(false)).toContain("Total spending cap in SOL");
});

it("shows the seller the same USDC price, deposits, available amount and SOL costs as the tool", () => {
  const zero = money("0", 0);
  const funded = money("5039280", 50);
  const quote = {
    offerPrice: usdc("1000001"), totalFromMain: funded, networkReserve: zero, transferFee: zero,
    fromMain: funded, agentBalance: zero, dailyRemaining: zero,
    sellerFunding: {
      price: usdc("1000001"), usdcDeposits: usdc("300001"), usdcAvailable: usdc("200000"), usdcAccountRent: money("2039280", 20),
      alreadyStaked: zero, claimDeposits: zero, lockedStake: zero, listingRent: price, registrationRent: zero,
      moderationRent: zero, firstClaimRecordRent: zero, setupFees: zero, feeReserve: zero, refundableClaimRent: zero, reclaimNow: zero,
    },
  } as EarnFundingQuote;
  const chat = shortOfferCard({ quote } as never);
  const answer = offerFigures(quote)!;
  for (const text of ["1.000001 USDC", "0.300001 USDC", "0.20 USDC", "0.003 SOL"]) {
    expect(answer.words).toContain(text);
    expect(JSON.stringify([chat.price, chat.total, chat.lines])).toContain(text);
  }
  expect(chat.details.some(row => row.value === "0.300001 USDC")).toBe(true);
  expect(answer.moves).toBe("0.00503928 SOL");
  expect(chat.total).toContain("0.00503928 SOL");
  expect(answer.words).toContain("Setup rent 0.003 SOL");
  expect(answer.words).toContain("Rent held in the agent's USDC account 0.00203928 SOL");
  expect(chat.details.find(row => row.label === "Rent held in the agent's USDC account")?.value).toContain("0.00203928 SOL");
  expect(chat.lines).toHaveLength(4);
});

it("gives a lamport amount in dollars at the card's own rate, rounding to the cent", () => {
  expect(atPriceRate("2500000", price)).toEqual(money("2500000", 25));
  expect(atPriceRate("2549999", price)).toEqual(money("2549999", 25));
  expect(atPriceRate("2550000", price)).toEqual(money("2550000", 26));
  expect(atPriceRate("3000999", { lamports: "3000999", usdCents: 30, quotedUsd: "0.3000999" })).toEqual(money("3000999", 30));
  expect(atPriceRate("1000", money("3000000", null))).toEqual(money("1000", null));
});

it("shows the minimum price and the supplier limit in dollars, with no SOL in the open, and names the capability in words", () => {
  const zero = money("0", 0);
  const quote = {
    quoteId: "fund_1", agentId: "agent", expiresAt: 0, confirmAction: true, offerPrice: price, requiresApproval: false,
    registration: zero, listings: zero, checks: zero, workingReserve: zero, networkReserve: zero, agentBalance: zero,
    requiredBalance: zero, fromMain: zero, transferFee: zero, totalFromMain: zero, dailyRemaining: zero,
    serviceAdmission: { minimumPriceLamports: "2500000", modelBudgetCents: 21, capabilities: "5" },
  } as unknown as EarnFundingQuote;
  const figures = renderToStaticMarkup(createElement(FundingFigures, { quote }));
  // Real test 8: dollars in the open; exact SOL figures only behind Details.
  expect(figures).toContain("<dd>$0.25</dd>");
  const inUsdc = renderToStaticMarkup(createElement(FundingFigures, { quote: { ...quote, offerPrice: usdc("32000000"),
    serviceAdmission: { minimumPriceLamports: "31578947", modelBudgetCents: 3000, capabilities: "1" } } }));
  expect(inUsdc).toContain("<dd>31.578947 USDC</dd>");
  expect(figures.split("<details")[0]).not.toMatch(/SOL/);
  expect(figures).toContain("General computation and file storage");
  expect(figures).not.toMatch(/lamports|capability mask/i);

  const terms = { ...DEFAULT_SELLER_TERMS, childPolicy: { allowedListings: ["Supplier"], maxDebitLamports: "1500000", returnBeforeSecs: 600 } };
  const details = renderToStaticMarkup(createElement(SellerDetails, { terms, price, proceeds: undefined } as never));
  expect(details).toContain("Total limit $0.15.");
  expect(details.split("<details")[0]).not.toMatch(/SOL/);
  expect(details).not.toContain("lamports");
});
