// Every view of another person's words says where they hold something nobody would see, and draws none of it.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainNames } from "../../../../main/market/plainNames.js";
import type { ReviewRecord } from "../../../../vendor/agenc-wallet/reviews.js";
import type { ApprovalView, JobResult, JobView, ServiceView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { ChatMarketCards, MarketChatCardsContext, type MarketChatCards } from "./ChatMarketCard.js";
import { ContestEntries } from "./ContestEntries.js";
import { DeliveryManifest } from "./DeliveryManifest.js";
import { InquiryTermsRows } from "./InquiryTerms.js";
import { JobConversation } from "./JobConversation.js";
import { JobRating } from "./JobRating.js";
import { ReviewHistory } from "./JobReview.js";
import { MarketApprovalToast } from "./MarketApprovalToast.js";
import { JobAcceptance, JobDelivery } from "./MarketJobs.js";
import { WorkApproval } from "./MarketWorkerJobs.js";
import { ApprovalCard } from "./parts.js";
import { ServiceDetails, ServiceSummary } from "./ServiceDetails.js";

const TURN = String.fromCodePoint(0x202e);
const LETTERS = [..."abc"].map(char => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join("");
const UNSEEN = new RegExp(`[${[[0, 8], [0xe, 0x1f], [0x7f, 0x9f], [0x200f, 0x200f], [0x202a, 0x202e], [0x2066, 0x206f], [0xe0000, 0xe0fff]]
  .map(([from, to]) => `\\u{${from!.toString(16)}}-\\u{${to!.toString(16)}}`).join("")}]`, "u");
/** Words of somebody else, named so a missing view is easy to find. */
const words = (what: string) => `${what}${TURN} said${LETTERS}`;
const shown = (what: string) => `${what}[1 hidden character] said[3 hidden characters]`;

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const price = money("50000000", 500), small = money("5000", 1);
const service = { listing: "L".repeat(43), name: words("Name"), summary: words("Summary"), description: words("Description"), category: "writing", tags: [], inputs: [words("Input")], outputs: [words("Output")],
  terms: [words("Term")], details: "ready", price, marketFee: null, rating: null, ratingCount: 0, jobsDone: 0, paid: small, buyers: 0, record: "ready", provider: "P".repeat(43),
  offeredBy: null, deliverySecs: 3600 } as unknown as ServiceView;
const approval = { id: "ask", agentId: "agent_1", agentName: "Ada", request: words("Request"), acceptance: [words("Check")], service, price, fees: small, deposits: money("100000", 2), fromMain: price,
  total: money("50100000", 502), expiresAt: Date.now() + 300_000, createdAt: 1, terms: { deadline: 2_000_000_000, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: null } } as unknown as ApprovalView;
const job = { cleanup: false, brief: words("Brief"), direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T", futureRent: small, task: "Task1", title: words("Title"),
  request: words("Request"), criteria: [words("Check")], reward: price, payout: price, deposit: small, deadline: 2_000_000_000, reviewSeconds: 86_400, rent: small, recordRent: small, feeReserve: small,
  modelBudgetCents: 19, networkFee: small, contest: false, depositReturns: true, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: "1".repeat(64), resultBytes: 40, preview: words("Result"),
  canSubmit: false, canRelease: false };
const quote = (action: "claim" | "submit"): WorkerQuote => plainNames({ flows: [], balances: [], id: `work_${action}`, agentId: "agent_1", action, job, expiresAt: Date.now() + 300_000,
  charge: small, dailyRemaining: price } as unknown as WorkerQuote);
const buying = { id: "job_1", role: "buying", kind: "request", status: "delivered", acceptance: [words("Check")], agentId: "" } as unknown as JobView;
const delivery = { text: `${words("Delivery")} https://example.org/a then ${words("More")}`, uri: `agenc://${words("address")}`, hash: "2".repeat(64), files: [], verified: true } as unknown as JobResult;
const review = { entries: [{ action: "dispute", signature: "s", fee: small, rent: small, bond: small, hash: "3".repeat(64), at: 1, deadline: null, note: words("Note"), attachments: [], evidenceUri: words("Address") }],
  historyAvailable: true, termsAvailable: true, resubmitBy: null, quote: null, draft: null } as unknown as ReviewRecord;
const cards = (part: Partial<MarketChatCards>): ReactElement => createElement(MarketChatCardsContext.Provider, { value: { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
  decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...part } }, createElement(ChatMarketCards, { sessionId: "chat" }));
const nothing = () => {};

const VIEWS: Record<string, { readonly view: ReactElement; readonly says: readonly string[] }> = {
  "a hire's card": { view: createElement(ApprovalCard, { approval: plainNames(approval), onDecide: async () => {} }), says: ["Summary", "Request", "Check"] },
  "a hire's card in a chat": { view: cards({ approvals: [plainNames(approval)], chats: { ask: "chat" } }), says: ["Request", "Check"] },
  "a card over the app": { view: createElement(MarketApprovalToast, { approvals: [], workAsks: [quote("claim")], onDecide: async () => {}, onOpenMarket: nothing }), says: [] },
  "a job's card": { view: createElement(WorkApproval, { quote: quote("claim"), name: "Ada", refresh: nothing, onNotice: nothing }), says: ["Brief", "Request", "Check"] },
  "a result's card": { view: createElement(WorkApproval, { quote: quote("submit"), name: "Ada", refresh: nothing, onNotice: nothing }), says: ["Result"] },
  "a job's card in a chat": { view: cards({ workAsks: [quote("submit")], chats: { work_submit: "chat" } }), says: ["Request", "Check", "Result"] },
  "a delivery": { view: createElement(JobDelivery, { job: buying, result: delivery, whole: "idle", onWhole: nothing }), says: ["Delivery", "More", "agenc://address"] },
  "an inspected delivery": { view: createElement(DeliveryManifest, { text: words("Delivery"), files: [{ name: "a.txt", type: "text/plain", bytes: 4, sha256: "4".repeat(64) }],
    previews: new Map([["a.txt", words("File")]]), repairs: [], verified: true, reviewEndsAt: null, onRetry: nothing, onRead: async () => {} }), says: ["Delivery", "File"] },
  "the checks of a job": { view: createElement(JobAcceptance, { job: buying }), says: ["Check"] },
  "a contest": { view: createElement(ContestEntries, { refresh: nothing, job: { ...buying, terms: { contest: { maxEntries: 2, releaseAt: 2_000_000_000 } }, contestEntries: [{ id: "e1", worker: "W1", recipient: "R1",
    hash: "5".repeat(64), dataHex: "00", submittedAt: 1_800_000_000, status: "rejected", text: words("Entry"), uri: null, reason: words("Reason") }] } as unknown as JobView }), says: ["Entry", "Reason"] },
  "the history of a review": { view: createElement(ReviewHistory, { jobId: "job_1", record: review, retry: nothing }), says: ["Note", "Address"] },
  "a conversation": { view: createElement(JobConversation, { entries: [{ author: "B", message: { id: "1", kind: "question", parent: null, body: words("Message") } }], me: "A", deadline: 1, waiting: null, onSend: async () => {} }), says: ["Message"] },
  "a review": { view: createElement(JobRating, { job: buying, review: { creator: "B", stars: 5, text: words("Review") } } as never), says: ["Review"] },
  "agreed terms": { view: createElement(InquiryTermsRows, { terms: { inquiry: { terms: [words("Term")], listing: "L", buyer: "B", provider: "P", version: "1", agreementHash: "h" } } as never }), says: ["Term"] },
  "a service": { view: createElement(ServiceDetails, { service }), says: ["Description", "Input", "Output", "Term"] },
  "a service's line": { view: createElement(ServiceSummary, { service }), says: ["Summary"] },
};

describe("another person's words on screen", () => {
  for (const [name, { view, says }] of Object.entries(VIEWS)) {
    it(`say what cannot be seen in ${name}`, () => {
      const html = renderToStaticMarkup(view);
      expect(html).not.toMatch(UNSEEN);
      for (const what of says) expect(html).toContain(shown(what));
    });
  }
});
