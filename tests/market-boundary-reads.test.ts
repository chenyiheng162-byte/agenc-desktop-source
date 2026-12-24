import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { WorkerJobView } from "../src/vendor/agenc-wallet/types.js";

const start = 1_800_000_000;
const money = { lamports: "5000", usdCents: 0.05 };
const claim: WorkerJobView = {
  task: "first", title: "First job", brief: "", request: "", criteria: [], direct: false, contest: false,
  buyer: "buyer", worker: "worker", treasury: "treasury", deadline: start + 3600, reviewSeconds: 3600,
  reward: money, payout: money, deposit: money, rent: money, recordRent: money, futureRent: money,
  feeReserve: money, networkFee: money, modelBudgetCents: null, selectionDeadline: null, depositReturns: null,
  releaseBy: null, releaseWindow: null, expiresAt: start - 10, resultHash: null, resultBytes: null,
  preview: null, canSubmit: false, canRelease: false,
};

let dom: MiniDom;
let root: Root;
beforeEach(async () => {
  vi.useFakeTimers({ now: start * 1000, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  (await import("../src/renderer/src/components/market/openJobsMemory.js")).resetOpenJobsMemoryForTest();
  (await import("../src/renderer/src/market.js")).forgetMarketPanel();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const elapsed = () => Date.now() - start * 1000;

/** Reopen Jobs in the preview Market. Each answer is a fresh page, just as it is over IPC. */
async function showJob(first = claim, backgroundOff = false) {
  const { keepOpenJobs, keepMarketPlace } = await import("../src/renderer/src/components/market/openJobsMemory.js");
  const { MarketPane } = await import("../src/renderer/src/components/market/MarketPane.js");
  const { marketCall } = await import("../src/renderer/src/market.js");
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const host = await mock.marketState(true);
  const state = { held: first, reads: [] as number[], tasks: [] as string[] };
  const page = () => ({ jobs: [], next: null, held: { ...state.held } });
  dom.window.agenc = {
    ...mock,
    marketState: async () => backgroundOff ? { ...host, backgroundPolling: false } : host,
    marketCall: async (method: string, params: { task: string }) => {
      if (method !== "work.list") return mock.marketCall(method, params);
      state.reads.push(elapsed());
      state.tasks.push(params.task);
      return { ok: true, result: page() };
    },
  };
  const { agents } = await marketCall("overview", {});
  keepMarketPlace({ place: "jobs", role: "working" });
  keepOpenJobs(agents[0]!, { page: page(), eligibility: "", short: undefined, address: "", balanceRead: null });
  await act(async () => root.render(createElement(MarketPane, {})));
  expect(dom.document.body.textContent).toContain(first.title);
  return state;
}

it("backs off a stuck claim after the first check and caps the wait at one minute", async () => {
  const state = await showJob();
  // Flush React between seconds. The old timer read on every one of these ticks.
  for (let second = 0; second < 12; second++) await advance(1000);
  expect(state.reads).toEqual([1000, 11_000]);
  await advance(19_000);
  await advance(40_000);
  await advance(60_000);
  await advance(60_000);
  expect(state.reads).toEqual([1000, 11_000, 31_000, 71_000, 131_000, 191_000]);
});

it("starts over for a different past expiry on the same job and stops without a boundary", async () => {
  const state = await showJob();
  await advance(1000);
  state.held = { ...claim, expiresAt: start - 1 };
  await advance(10_000);
  await advance(1000);
  state.held = { ...claim, expiresAt: null };
  await advance(10_000);
  await advance(120_000);
  expect(state.reads).toEqual([1000, 11_000, 12_000, 22_000]);
});

it("checks each new release boundary and task promptly, then stops at cleanup", async () => {
  const window = { pauseAt: start + 3, resumeAt: start + 16, lateRecipient: "buyer", notice: "" };
  const state = await showJob({ ...claim, expiresAt: start + 20, releaseBy: start + 15, releaseWindow: { ...window, phase: "early" } });
  await advance(3000);
  state.held = { ...state.held, releaseWindow: { ...window, phase: "paused" } };
  await advance(10_000);
  state.held = { ...state.held, releaseWindow: { ...window, phase: "late" } };
  await advance(3000);
  await advance(5000); // A claim expires one second after expiresAt.
  state.held = { ...state.held, task: "second" };
  await advance(10_000);
  state.held = { ...state.held, cleanup: true };
  await advance(1000);
  await advance(120_000);
  expect(state.reads).toEqual([3000, 13_000, 16_000, 21_000, 31_000, 32_000]);
  expect(state.tasks.at(-1)).toBe("second");
  expect(dom.document.body.textContent).toContain("This job is over for your agent.");
});

it("waits for visibility and for focus when background polling is off, then catches up once", async () => {
  let focused = true;
  Object.assign(dom.document, { hasFocus: () => focused });
  const state = await showJob(claim, true);
  focused = false;
  Object.assign(dom.document, { hidden: true });
  await advance(60_000);
  expect(state.reads).toEqual([]);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(state.reads).toEqual([]);
  focused = true;
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
  await advance(10_000);
  expect(state.reads).toEqual([60_000, 70_000]);
});

it("cancels a missed check when the held job leaves the screen", async () => {
  const state = await showJob();
  Object.assign(dom.document, { hidden: true });
  await advance(1000);
  await act(async () => root.render(null));
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  await advance(60_000);
  expect(state.reads).toEqual([]);
});

it("backs off expired offer quotes, forgets retries on an edit and takes stale costs off screen while hidden", async () => {
  const { useOfferEditQuote } = await import("../src/renderer/src/components/market/offerEditQuote.js");
  const reads: number[] = [];
  dom.window.agenc = {
    marketCall: async (_method: string, { offerId }: { offerId: string }) => {
      reads.push(elapsed());
      return { ok: true, result: { quoteId: offerId, expiresAt: offerId === "old" ? start * 1000 : Date.now() + 30_000 } };
    },
  };
  function Costs({ offerId }: { offerId: string }) {
    return useOfferEditQuote({ agentId: "worker", offerId }).quote?.quoteId ?? "";
  }
  await act(async () => root.render(createElement(Costs, { offerId: "old" })));
  await advance(200);
  expect(dom.document.body.textContent).toBe("");
  await advance(10_000);
  await advance(20_000);
  expect(reads).toEqual([200, 10_200, 30_200]);
  await act(async () => root.render(createElement(Costs, { offerId: "new" })));
  await advance(200);
  expect(dom.document.body.textContent).toBe("new");
  Object.assign(dom.document, { hidden: true });
  await advance(30_000);
  await advance(60_000);
  expect(dom.document.body.textContent).toBe("");
  expect(reads).toHaveLength(4);
  Object.assign(dom.document, { hidden: false });
  await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
  expect(reads).toHaveLength(5);
});
