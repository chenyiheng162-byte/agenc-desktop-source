// A private job's delivery is private. The note a decision on it carries is not, and the question says so.
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";

const PRIVATE = "This job is private. This note and its files are not, so leave private details out.";
let dom: ReturnType<typeof installMiniDom>;
beforeEach(() => {
  dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set(value) { node.value = value; } });
    return node;
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each([true, false])("a decision on a delivery says who can read its note (private job %s)", async (isPrivate) => {
  const { MarketJobs } = await import("./MarketJobs.js");
  const { createRoot } = await import("react-dom/client");
  const price = { lamports: "5000000", usdCents: 50 };
  const hash = "a".repeat(64);
  const job = { id: "job_1", role: "buying", kind: "hire", agentId: "agent_1", title: "Summary", request: "Sum this up.", acceptance: [], price, status: "delivered",
    statusText: "Delivered.", createdAt: 1, updatedAt: 1, task: "Task1", listing: "Listing1", provider: "Provider1", result: { text: "Three points.", uri: null, hash, verified: true, files: [] },
    autoApproveAt: Date.now() + 3_600_000, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: true, canAskChanges: true, canRefund: true,
    canRate: false, rating: null, ratingCost: null, turnDownRecorded: true, firstRecordCost: null, receiptUrl: null, error: null,
    ...(isPrivate && { terms: { deadline: 2_000_000_000, reviewWindowSecs: 86_400, listingDurationSecs: null, admission: { privateInputs: { required: true } } } }) };
  const quote = { id: "review", claim: "claim", claimGeneration: "4", submissionCount: 1, deliveryHash: hash, actions: ["change", "reject"], canPay: true,
    payer: "buyer", fee: price, bond: price, disputeRent: price, disputeTotal: price, rejectionTotal: price, rejectionRent: price };
  dom.window.agenc = { timeline: true, marketCall: async (method: string) =>
    ({ ok: true, result: method === "jobs.reviewRecord" ? { quote, termsAvailable: true, entries: [], historyAvailable: true } : { job } }) };
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const text = () => dom.document.body.textContent;
  try {
    await act(async () => root.render(createElement(MarketJobs, {
      data: { overview: { agents: [], capabilities: ["private-job-inputs"] }, buying: [job], working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    })));
    expect(text()).not.toContain(PRIVATE);
    await vi.waitFor(() => expect(buttonNamed(dom, "Turn it down")).toBeDefined());
    await act(async () => { buttonNamed(dom, "Turn it down")!.dispatchEvent(new MiniEvent("click")); });
    expect(text()).toContain("Anyone with the address can read these notes and files.");
    expect(text().includes(PRIVATE)).toBe(isPrivate);
  } finally {
    await act(async () => root.unmount());
  }
}, 20_000);
