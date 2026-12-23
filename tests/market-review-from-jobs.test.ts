// 0.1.39 moved the cards that ask for a yes from above every place to Notifications. A job that "needs your ok" then
// offered only "Do not post" on Jobs: nothing there led to its price and its yes.
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { ApprovalView, JobView, Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const agent = { id: "agent_1", name: "My assistant", scope: null, address: "", balance: usd(300), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
  budgetCents: 500, policy: { askAboveCents: 0, refill: { enabled: true, topUpToCents: 1, perDayCents: 500 } }, createdAt: 1,
  earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(0), offers: [], offer: null,
    offerCost: null, wordsCost: null, retired: false, retire: null } };
const overview = { network: "mainnet", capabilities: [], main: { address: "", balance: usd(5_000), balanceKnown: true, spent: usd(0) }, held: usd(0),
  solUsd: 100, offline: false, earning: "open", backup: { at: 1, upToDate: true }, postCost: null, agents: [agent] } as unknown as WalletOverview;
const job = { id: "job_1", agentId: "agent_1", role: "buying", kind: "request", title: "A haiku about our garden", request: "A haiku about our garden",
  status: "needs_approval", statusText: "Waiting for you to approve $3.00.", price: usd(300), canApprove: false, canRefund: true, canAskChanges: false,
  canRate: false, canDispute: false, autoApproveAt: null, turnDown: null, task: null, result: null, rating: null, receiptUrl: null, createdAt: 1, updatedAt: 1 } as unknown as JobView;
const approval = { id: "approval_1", jobId: "job_1", agentId: "agent_1", agentName: "My assistant", kind: "request", service: null, request: job.request,
  price: usd(300), deposits: usd(5), fees: usd(1), fromMain: usd(305), createdAt: Date.now(), expiresAt: Date.now() + 600_000 } as ApprovalView;

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([
  ["a job that needs the person's yes to its card in Notifications", [job], "Review", "market-tab-notifications"],
  ["an empty list to Hire", [], "See what is on offer", "market-tab-hire"],
] as const)("leads from %s, and the keyboard goes along", async (_what, jobs, label, tab) => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  dom.window.agenc = {
    timeline: true, marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: false, agentId: "agent_1" }),
    onMarketState: () => () => {}, onMarketEvent: () => () => {}, marketOfferAsks: async () => [], marketChatCards: async () => ({}),
    marketCall: async (method: string, params: { role?: string }) => {
      const answers: Record<string, unknown> = { overview, "approvals.list": { approvals: jobs.length ? [approval] : [] },
        "jobs.list": { jobs: params.role === "buying" ? jobs : [] }, "activity.list": { activity: [] }, "market.find": { services: [], total: 0, fee: null } };
      return method === "approvals.page" ? { ok: false, error: { code: "BAD_REQUEST", message: "Read the approval list." } }
        : { ok: true, result: answers[method] ?? null };
    },
  };
  (await import("../src/renderer/src/components/market/openJobsMemory.js")).keepMarketPlace({ place: "jobs", role: "buying" });
  const { createRoot } = await import("react-dom/client");
  const { MarketPane } = await import("../src/renderer/src/components/market/MarketPane.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
  const press = async (button: MiniElement) => {
    button.focus();
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await settle();
  };
  const selected = () => dom.document.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute("id");
  try {
    await act(async () => root.render(createElement(MarketPane)));
    await settle();
    expect(selected()).toBe("market-tab-jobs");
    for (const row of dom.document.querySelectorAll(".market-job-row")) await press(row);
    await press(buttonNamed(dom, label)!);
    expect(selected()).toBe(tab);
    expect(dom.document.activeElement.getAttribute("id")).toBe(tab);
    expect(dom.document.querySelectorAll(".market-wait-row").map(row => row.textContent.includes("Post a request"))).toEqual(jobs.map(() => true));
  } finally { await act(async () => root.unmount()); }
});
