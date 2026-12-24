/**
 * 0.1.23, a mainnet test on 2026-12-03: "Submit room result for $0.13" was pressed in Waiting for you. The
 * item left at once, the job's row in Jobs > Working on said "Your agent is working on this job.", and about a minute
 * later the wallet logged only that the transaction expired with its outcome unknown. Nothing in the app said so; only
 * Refresh jobs brought Submit back. Before that, the row had flickered between "The room's result is ready" and
 * "working" while nothing changed.
 *
 * Now the wallet (agenc-protocol 0.1.23) checks the send at once and answers in plain words, marks a step that waits
 * for the network (`JobView.sending`, with its own line) and a result that waits for a Submit (`JobView.resultReady`),
 * and the next card says when the last try did not go through (`WorkerQuote.lastTry`). Market keeps those words where
 * the person looks: the line above Market, kept while Market is away, the job's row, and the card that comes back.
 * The real Market pane, mounted in a minimal DOM over a pretend wallet.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { lastTryWords, ROOM_RESULT_READY, resultReadyNow, workingJobText } from "../src/renderer/src/components/market/roomResultWords.js";

const NOW = Date.now();
const TASK = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const WORKING = "Your agent is working on this job.";
const SUBMITTING = "Submitting. Waiting for the network to confirm.";
const NOT_LANDED = "The submission did not reach the network. Nothing was sent and nothing was spent. Submit it again.";
const PENDING = "The submission was sent, but the network has not confirmed it yet. Market checks again by itself. If it did not go through, Submit comes back in Waiting for you.";

function heldJob(patch: Partial<JobView> = {}): JobView {
  return {
    id: `earn_agent_codex_${TASK}`, role: "working", kind: "request", agentId: "agent_codex", title: "Write a haiku about autumn leaves",
    request: "Write a haiku about autumn leaves.", acceptance: [], price: usd(125), status: "working", statusText: WORKING,
    createdAt: NOW - 600_000, updatedAt: NOW - 60_000, task: TASK, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false,
    canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false,
    firstRecordCost: null, receiptUrl: null, error: null, marketplaceDeadline: Math.floor(NOW / 1000) + 7200, resultReady: true,
    ...patch,
  } as JobView;
}

function submitQuote(id: string, lastTry?: WorkerQuote["lastTry"]): WorkerQuote {
  return {
    id, agentId: "agent_codex", action: "submit", charge: usd(13), dailyRemaining: usd(500), expiresAt: NOW + 300_000,
    flows: [{ label: "Submission rent", from: "Agent1111111111111111111111111111111111111111", to: "Submission11111111111111111111111111111111111", amount: usd(12) }],
    balances: [{ account: "Agent1111111111111111111111111111111111111111", net: usd(-13) }],
    ...(lastTry && { lastTry }),
    job: {
      task: TASK, title: "Write a haiku about autumn leaves", brief: "Write a haiku about autumn leaves.", request: "Write a haiku about autumn leaves.",
      criteria: [], direct: false, contest: false, selectionDeadline: null, buyer: "Buyer11111111111111111111111111111111111111", worker: "Agent1111111111111111111111111111111111111111",
      treasury: "Treasury1111111111111111111111111111111111111", reward: usd(125), payout: usd(119), deposit: usd(13), rent: usd(12), recordRent: usd(0),
      futureRent: null, feeReserve: usd(1), networkFee: usd(1), modelBudgetCents: 50, deadline: Math.floor(NOW / 1000) + 7200, reviewSeconds: 3600,
      releaseBy: null, releaseWindow: null, expiresAt: null, depositReturns: null, resultHash: "ab".repeat(32), resultBytes: 64,
      preview: "Crimson leaves drift down\nwhispering to the cold earth\nautumn lets them go", canSubmit: true, canRelease: true,
    } as unknown as WorkerQuote["job"],
  };
}

function overview(): WalletOverview {
  return {
    network: "mainnet", capabilities: ["earn-finishing", "chosen-work"],
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0), solUsd: 100, pendingApprovals: 0, offline: false, earning: "open", backup: { at: NOW, upToDate: true }, postCost: null,
    agents: [{
      id: "agent_codex", name: "Codex", scope: null, budgetCents: 500, address: "Agent1111111111111111111111111111111111111111",
      balance: usd(300), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
      policy: { askAboveCents: 500, refill: { enabled: true, topUpToCents: 1, perDayCents: 500 } },
      earn: { enabled: true, state: "working", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(100), offers: [], offer: null,
        offerCost: null, wordsCost: null, retired: false, retire: null, chooseOpenJobs: true, heldChosenJob: true },
      createdAt: NOW - 86_400_000,
    }] as unknown as WalletOverview["agents"],
  };
}

describe("the words for a chosen step the network did not confirm (0.1.23)", () => {
  it("says the step on the job's line while it waits for the network, never that the agent is working", () => {
    const sending = heldJob({ sending: "submit", resultReady: undefined, statusText: SUBMITTING });
    expect(workingJobText(sending, [], sending.statusText, NOW)).toBe(SUBMITTING);
    // Even with a card still listed (it never is while one waits), the step waiting for the network comes first.
    expect(workingJobText(sending, [submitQuote("work_old")], sending.statusText, NOW)).toBe(SUBMITTING);
    for (const words of ["Taking the job. Waiting for the network to confirm.", "Giving the job back. Waiting for the network to confirm."]) {
      expect(workingJobText(heldJob({ sending: "claim", resultReady: undefined, statusText: words }), [], words, NOW)).toBe(words);
    }
  });

  it("keeps saying the result is ready while its Submit card is quoted again, so the line does not flicker", () => {
    const ready = heldJob();
    // The card is listed, then gone a moment (it ran out and is being asked for again), then back: one line throughout.
    for (const asks of [[submitQuote("work_1")], [], [submitQuote("work_2")]]) expect(workingJobText(ready, asks, WORKING, NOW)).toBe(ROOM_RESULT_READY);
    // Not ready: the wallet's own words. Past its time to deliver nothing can be submitted, so it is not said to be ready.
    expect(workingJobText(heldJob({ resultReady: undefined }), [], WORKING, NOW)).toBe(WORKING);
    const late = heldJob({ marketplaceDeadline: Math.floor(NOW / 1000) - 60 });
    expect(resultReadyNow(late, NOW)).toBe(false);
    expect(workingJobText(late, [], WORKING, NOW)).toBe(WORKING);
    expect(resultReadyNow(heldJob({ status: "delivered" }), NOW)).toBe(false);
    expect(resultReadyNow(heldJob({ role: "buying" }), NOW)).toBe(false);
  });

  it("words a card that comes back after a try that did not go through", () => {
    expect(lastTryWords("not_landed")).toBe("The last try did not go through. Nothing was sent.");
    expect(lastTryWords("failed")).toBe("The last try did not go through. Only its network fee was spent.");
    expect(lastTryWords(undefined)).toBeNull();
    for (const words of [SUBMITTING, NOT_LANDED, PENDING, lastTryWords("not_landed")!, lastTryWords("failed")!, ROOM_RESULT_READY]) {
      expect(words).not.toMatch(/—|\breal\b/i);
    }
  });
});

describe("Market after a Submit whose transaction was not confirmed", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  const settle = (ms = 60) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The pretend wallet: the held job, the cards that wait, and a yes that answers when the test says. */
  function wallet() {
    const state = { job: heldJob(), pending: [submitQuote("work_1")] as WorkerQuote[], decides: [] as string[],
      answer: null as null | ((reply: { ok: boolean; result?: { approved: boolean }; error?: { code: string; message: string } }) => void) };
    const listeners: Array<(event: { type: string; approvalId?: string }) => void> = [];
    const emit = (approvalId?: string) => {
      for (const listener of listeners) listener(approvalId ? { type: "approval", approvalId } : { type: "overview" });
    };
    dom.window.agenc = {
      timeline: true,
      marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: false, agentId: "agent_codex" }),
      onMarketState: () => () => {},
      onMarketEvent: (callback: (event: { type: string }) => void) => { listeners.push(callback); return () => {}; },
      marketOfferAsks: async () => [],
      marketChatCards: async () => ({}),
      marketCall: async (method: string, params: Record<string, unknown>) => {
        switch (method) {
          case "overview": return { ok: true, result: overview() };
          case "approvals.page": return { ok: true, result: { entries: [] } };
          case "jobs.list": return { ok: true, result: { jobs: params.role === "working" ? [state.job] : [], next: null } };
          case "activity.list": return { ok: true, result: { activity: [] } };
          case "market.find": return { ok: true, result: { services: [], total: 0, fee: null } };
          case "work.pending": return { ok: true, result: state.pending };
          case "work.decide": {
            state.decides.push(String(params.id));
            // As the wallet does: the card leaves the list before the send, the job's journal holds the signed attempt.
            state.pending = state.pending.filter((quote) => quote.id !== params.id);
            state.job = heldJob({ sending: "submit", resultReady: undefined, statusText: SUBMITTING });
            emit();
            return new Promise((resolve) => { state.answer = resolve; });
          }
          default: return { ok: true, result: null };
        }
      },
    };
    return { state, emit };
  }

  async function mount() {
    const memory = await import("../src/renderer/src/components/market/openJobsMemory.js");
    // Market as a tester had it: Jobs, Working on.
    memory.keepMarketPlace({ place: "jobs", role: "working" });
    const { createRoot } = await import("react-dom/client");
    const { MarketPane } = await import("../src/renderer/src/components/market/MarketPane.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(MarketPane)); });
    await settle(300);
    return {
      text: () => (container.textContent ?? "").replace(/\s+/g, " "),
      banner: () => container.querySelector("div.market-banner")?.textContent ?? null,
      unmount: () => act(async () => { root.unmount(); container.remove(); }),
    };
  }
  const press = async (label: string) => {
    const button = buttonNamed(dom, label);
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => { button.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: true })); });
    await settle(100);
  };

  async function mountChat() {
    const { createRoot } = await import("react-dom/client");
    const { ChatMarketCards, MarketChatCardsContext } = await import("../src/renderer/src/components/market/ChatMarketCard.js");
    const { useMarketApprovals } = await import("../src/renderer/src/market.js");
    const { chatCardRecords } = await import("../src/renderer/src/components/market/chatCardRecords.js");
    let latest = "first";
    function Chat() {
      const cards = useMarketApprovals(true);
      return createElement(MarketChatCardsContext.Provider, { value: { ...cards, openMarket() {} } },
        createElement(ChatMarketCards, { sessionId: "chat", latestUserId: latest }));
    }
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => root.render(createElement(Chat)));
    return { container, root, chatCardRecords, nextTurn: () => { latest = "second"; } };
  }

  it.each(["chat", "market"])("dismisses a Submit from %s in both views, ignores stale replies and leaves Review submission", async place => {
    const { state, emit } = wallet();
    const old = state.pending[0]!;
    old.job = { ...old.job, claimId: "work_taken", roomResult: true };
    old.expiresAt = Date.now() + 1_000;
    const bridge = dom.window.agenc as { marketCall: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const call = bridge.marketCall;
    let late: (() => void) | undefined;
    let hold = false;
    const calls = vi.spyOn(bridge, "marketCall").mockImplementation(async (method, params) => {
      if (method === "work.list") return { ok: true, result: { held: old.job, jobs: [], next: null } };
      if (method === "work.pending" && hold) return new Promise(resolve => {
        late = () => resolve({ ok: true, result: [old] });
      });
      return call(method, params);
    });
    Object.assign(bridge, { marketChatCards: async () => ({ work_1: "chat" }) });
    const view = await mount();
    const { container, root, chatCardRecords } = await mountChat();
    try {
      if (place === "market") await press("Review");
      await settle(1_200);
      hold = true;
      emit(old.id);
      await settle(2_000);
      expect(late).toBeDefined();
      const buttons = dom.document.querySelectorAll("button").filter(b => b.textContent === "Dismiss");
      expect(buttons).toHaveLength(2);
      if (place === "chat") buttons.reverse();
      calls.mockClear();
      await act(async () => { buttons[0]!.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: false })); });
      expect(calls).not.toHaveBeenCalled();
      await act(async () => {
        for (const button of buttons) button.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: true }));
      });
      expect(calls.mock.calls).toEqual([["work.dismiss", { id: old.id }]]);
      expect(dom.document.querySelector(".market-wait-row")).toBeNull();
      expect(container.querySelector("article")).toBeNull();
      expect(container.textContent).toContain("You said no.");
      expect(chatCardRecords("chat")).toMatchObject([{ id: old.id, outcome: "declined" }]);
      hold = false;
      await act(async () => late!());
      emit(old.id);
      await settle(2_500);
      expect(buttonNamed(dom, "Dismiss")).toBeUndefined();
      expect(buttonNamed(dom, "Get a new price")).toBeUndefined();
      expect(dom.document.querySelector(".market-wait-row")).toBeNull();
      expect(view.text()).toContain(ROOM_RESULT_READY);
      await press("Browse open jobs");
      expect(buttonNamed(dom, "Review submission")).toBeDefined();
      expect(state.decides).toEqual([]);
      expect(calls.mock.calls.map(([method]) => method)).not.toContain("work.quote");
    } finally { await act(async () => root.unmount()); await view.unmount(); }
  });

  it.each(["claim", "submit", "release"] as const)("keeps a lapsed %s in both places until one press, then needs a fresh yes", async action => {
    const { state, emit } = wallet();
    const old = state.pending[0]!;
    old.action = action;
    old.expiresAt = Date.now() + 2_000;
    old.job = { ...old.job, claimId: "work_taken", roomResult: true };
    const next = { ...old, id: "work_2", charge: usd(24), expiresAt: Date.now() + 300_000 };
    const bridge = dom.window.agenc as { marketCall: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const call = bridge.marketCall;
    let reply!: () => void;
    const calls = vi.spyOn(bridge, "marketCall").mockImplementation(async (method, params) => {
      if (method !== "work.requote") return call(method, params);
      return new Promise(resolve => { reply = () => resolve({ ok: true, result: next }); });
    });
    Object.assign(bridge, { marketChatCards: async () => ({ work_1: "chat", work_2: "chat" }) });
    const view = await mount();
    const { container, root, chatCardRecords, nextTurn } = await mountChat();
    const verb = { claim: "Take job, put down", submit: "Submit result for", release: "Give job back for" }[action];
    const buttons = (text: string) => dom.document.querySelectorAll("button").filter(b => b.textContent.trim() === text);
    const prices = () => calls.mock.calls.filter(([method]) => method === "work.requote" || method === "work.quote");
    try {
      if (action !== "release") await press("Review");
      const row = dom.document.querySelector(".market-wait-row");
      const line = dom.document.querySelector(".market-wait-line")!;
      const lineBox = line.getBoundingClientRect();
      vi.spyOn(line, "getBoundingClientRect").mockReturnValue({ ...lineBox, height: 74 } as typeof lineBox);
      const card = container.querySelector("article")!;
      const box = card.getBoundingClientRect();
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ ...box, height: 480 } as typeof box);
      nextTurn();
      await settle(old.expiresAt - Date.now());
      state.pending = [];
      emit(old.id);
      await settle(2_500);
      expect(prices()).toEqual([]);
      expect(view.text()).toContain("This price has lapsed.");
      expect(container.textContent).toContain(old.job.title);
      expect(card.style.minHeight).toBe("480px");
      expect(line.style.minHeight).toBe("74px");
      expect(container.textContent).toContain("This price has lapsed.");
      expect(buttons(verb + " $0.13")).toHaveLength(0);
      expect(buttons("Get a new price")).toHaveLength(2);
      const both = buttons("Get a new price");
      const dismiss = buttons("Dismiss");
      await act(async () => { both[0]!.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: false })); });
      expect(prices()).toEqual([]);
      await act(async () => {
        if (action === "claim") both.reverse();
        for (const button of both) button.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: true }));
        // A click from the other view can arrive before React paints the disabled button.
        for (const button of dismiss) button.dispatchEvent(Object.assign(new MiniEvent("click"), { isTrusted: true }));
      });
      expect(prices()).toEqual([["work.requote", { id: old.id }]]);
      expect(calls.mock.calls.map(([method]) => method)).not.toContain("work.dismiss");
      expect(buttons("Dismiss")).toHaveLength(2);
      expect(buttons("Dismiss").every(b => b.hasAttribute("disabled"))).toBe(true);
      // The wallet can publish the approval before it replies to the request.
      state.pending = [next];
      emit(next.id);
      await settle(2_000);
      expect(dom.document.querySelectorAll(".market-wait-row")).toHaveLength(1);
      await act(async () => reply());
      expect(dom.document.querySelector(".market-wait-row")).toBe(row);
      expect(dom.document.querySelector(".market-wait-details")?.hasAttribute("hidden")).toBe(false);
      expect(container.textContent).not.toContain("no longer waiting");
      expect(container.querySelectorAll("[data-chat-market-card]")).toHaveLength(1);
      expect(chatCardRecords("chat")).toMatchObject([{ id: next.id, anchor: "first" }]);
      const yes = verb + " $0.24";
      expect(buttons(yes)).toHaveLength(2);
      expect(buttons(yes).every(b => b.hasAttribute("disabled"))).toBe(true);
      expect(view.text()).toContain("Submission rent");
      expect(state.decides).toEqual([]);
      await settle(1_000);
      expect(buttons(yes).every(b => !b.hasAttribute("disabled"))).toBe(true);
      await press(yes);
      expect(state.decides).toEqual([next.id]);
      expect(prices()).toHaveLength(1);
      state.answer!({ ok: false, error: { code: "NETWORK", message: PENDING } });
      await settle(100);
      if (action === "submit") expect(view.banner()).toContain(PENDING);
    } finally { await act(async () => root.unmount()); await view.unmount(); }
  });

  it.each(["claim", "submit", "release"] as const)("can collapse an open %s after expiry without accepting, dismissing or repricing", async action => {
    const { state } = wallet();
    const quote = state.pending[0]!;
    quote.action = action;
    if (action === "submit") quote.job = { ...quote.job, claimId: "work_taken", roomResult: true };
    quote.expiresAt = Date.now() + 2_000;
    const calls = vi.spyOn(dom.window.agenc as { marketCall: (method: string) => Promise<unknown> }, "marketCall");
    const view = await mount();
    try {
      await press("Review");
      expect(buttonNamed(dom, "Hide")?.getAttribute("aria-expanded")).toBe("true");
      await settle(2_500);
      expect(view.text()).toContain("This price has lapsed.");
      expect(buttonNamed(dom, "Hide")?.getAttribute("aria-expanded")).toBe("true");
      await press("Hide");
      const row = dom.document.querySelector(".market-wait-row")!;
      expect(row.querySelector(".market-wait-details")).toBeNull();
      expect(row.querySelectorAll("button").filter(b => b.textContent === "Get a new price")).toHaveLength(1);
      expect(row.querySelectorAll("button").filter(b => b.textContent === "Dismiss")).toHaveLength(1);
      expect(calls.mock.calls.filter(([method]) => ["work.decide", "work.dismiss", "work.requote", "work.quote"].includes(method))).toEqual([]);
    } finally { await view.unmount(); }
  });

  it("keeps a lapsed row in order and never revives a card answered at the deadline", async () => {
    const { state, emit } = wallet();
    const [early, late] = [submitQuote("work_a"), submitQuote("work_b")];
    early.job = { ...early.job, title: "First job" };
    late.action = "release";
    late.job = { ...late.job, title: "Second job", task: "job_b" };
    early.expiresAt = Date.now() + 1_000;
    late.expiresAt = Date.now() + 3_000;
    state.pending = [early, late];
    const view = await mount();
    try {
      await settle(800);
      state.pending = [late];
      emit(early.id);
      await settle(1_100);
      expect(view.text()).toContain("This price has lapsed.");
      expect(view.text().indexOf("First job")).toBeLessThan(view.text().indexOf("Second job"));
      await press("Review");
      await press("Give job back for $0.13");
      expect(state.decides).toEqual([late.id]);
      await settle(3_000);
      expect(dom.document.querySelectorAll(".market-wait-row")).toHaveLength(1);
      expect(view.text()).not.toContain("Second job");
      state.answer!({ ok: true, result: { approved: true } });
      await settle(100);
    } finally { await view.unmount(); }
  });

  it("keeps a finished job in place with no price button", async () => {
    const { state, emit } = wallet();
    state.pending[0]!.expiresAt = Date.now() + 1_000;
    const view = await mount();
    try {
      await settle(1_500);
      state.pending = [];
      state.job = heldJob({ status: "paid", resultReady: undefined, updatedAt: Date.now() });
      emit();
      await settle(21_000);
      expect(dom.document.querySelector(".market-wait-row")?.textContent).toContain("This job is finished.");
      expect(buttonNamed(dom, "Get a new price")).toBeUndefined();
      expect(state.decides).toEqual([]);
    } finally { await view.unmount(); }
  });

  it("allows another press after a connection failure and stops on a closed job", async () => {
    const { state, emit } = wallet();
    const old = state.pending[0]!;
    old.action = "claim";
    old.expiresAt = Date.now() + 1_000;
    const bridge = dom.window.agenc as { marketCall: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const call = bridge.marketCall;
    let attempts = 0;
    vi.spyOn(bridge, "marketCall").mockImplementation(async (method, params) => {
      if (method !== "work.requote") return call(method, params);
      if (++attempts === 1) throw Error("offline");
      return { ok: false, error: { code: "WORK_ENDED", message: "Someone else took this job." } };
    });
    const view = await mount();
    try {
      await settle(1_000);
      state.pending = [];
      emit(old.id);
      await settle(2_000);
      await press("Get a new price");
      await settle(30_000);
      expect(attempts).toBe(1);
      await press("Get a new price");
      emit();
      await settle(2_000);
      expect(view.text()).toContain("Someone else took this job.");
      expect(buttonNamed(dom, "Get a new price")).toBeUndefined();
      expect(dom.document.querySelector(".market-waiting")?.querySelector(".market-count")?.textContent).toBe("0");
      await press("Dismiss");
      expect(dom.document.querySelector(".market-wait-row")).toBeNull();
      expect(attempts).toBe(2);
      expect(state.decides).toEqual([]);
    } finally { await view.unmount(); }
  });

  it("asks the agent to hand in an expired proposal again without quoting the owner's delivery", async () => {
    const { state } = wallet();
    const old = state.pending[0]!;
    old.job = { ...old.job, proposal: true, ownDeliveryText: "Proposal" };
    old.expiresAt = Date.now() + 1_000;
    const view = await mount();
    try {
      await settle(1_000);
      expect(view.text()).toContain("hand it in again");
      expect(buttonNamed(dom, "Get a new price")).toBeUndefined();
    } finally { await view.unmount(); }
  });

  it("shows one count on the tab and over the list after a card ran out", async () => {
    const { state, emit } = wallet();
    const old = state.pending[0]!;
    old.job = { ...old.job, proposal: true, ownDeliveryText: "Proposal" };
    old.expiresAt = Date.now() + 4_000;
    const view = await mount();
    const count = (id: string) => Number(dom.document.querySelector(`[id="${id}"]`)!.querySelector(".market-count")!.textContent || 0);
    try {
      expect([count("market-tab-notifications"), count("market-needs-title")]).toEqual([1, 1]);
      // Only the agent can hand it in again: the row stays, but it asks nothing of the person.
      await settle(5_000);
      emit("work_1");
      await settle(500);
      expect([count("market-tab-notifications"), count("market-needs-title")]).toEqual([0, 0]);
    } finally { await view.unmount(); }
  });

  it.each(["chat", "market"])("checks the time on a %s click even if the expiry timer has not run", async place => {
    const { state } = wallet();
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const { WorkApproval } = await import("../src/renderer/src/components/market/MarketWorkerJobs.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const quote = state.pending[0]!;
    const draw = (quote: WorkerQuote) => act(async () => root.render(place === "chat"
      ? createElement(ChatWorkCard, { key: quote.id, quote, waiting: true, onOpenMarket() {} })
      : createElement(WorkApproval, { key: quote.id, quote, name: "Codex", refresh() {}, onNotice() {} })));
    try {
      const label = "Submit result for $0.13";
      await draw({ ...quote, job: { ...quote.job, resultBytes: 24000 } });
      await settle(1_000);
      expect(buttonNamed(dom, label)?.hasAttribute("disabled")).toBe(true);
      expect(buttonNamed(dom, "Decline")?.hasAttribute("disabled")).toBe(false);
      expect(buttonNamed(dom, place === "chat" ? "Open job" : "Inspect full result")).toBeTruthy();
      await draw(quote);
      await settle(1_000);
      expect(buttonNamed(dom, label)?.hasAttribute("disabled")).toBe(false);
      vi.setSystemTime(quote.expiresAt);
      await press(label);
      expect(state.decides).toEqual([]);
      expect(buttonNamed(dom, label)).toBeUndefined();
      expect(container.textContent).toContain("This price has lapsed.");
      await draw({ ...quote, id: "work_stale", expiresAt: Date.now() - 60_000 });
      expect(buttonNamed(dom, label)).toBeUndefined();
      expect(container.textContent).not.toContain("Quote expires");
      await draw({ ...quote, id: "work_new", expiresAt: Date.now() + 1_500 });
      await settle(1_499);
      expect(buttonNamed(dom, label)?.hasAttribute("disabled")).toBe(false);
      await settle(1);
      expect(buttonNamed(dom, label)).toBeUndefined();
      expect(state.decides).toEqual([]);
    } finally { await act(async () => root.unmount()); }
  });

  it("keeps Notifications above Hire without moving the draft or losing an open review", async () => {
    const { state, emit } = wallet();
    state.pending = [];
    const view = await mount();
    const tab = dom.document.querySelector('[id="market-tab-notifications"]')!;
    const inbox = dom.document.querySelector('[id="market-place-notifications"]')!;
    const openInbox = () => act(async () => { tab.dispatchEvent(new MiniEvent("click")); });
    try {
      expect(dom.document.querySelector(".market-nav")!.querySelectorAll("button").map(button =>
        button.querySelector(".market-nav-label")?.textContent)).toEqual(["Home", "Hire", "Jobs", "Notifications"]);
      expect(tab.getAttribute("aria-controls")).toBe(inbox.getAttribute("id"));
      expect(inbox.getAttribute("aria-labelledby")).toBe(tab.getAttribute("id"));
      expect(tab.hasAttribute("disabled")).toBe(false);
      await openInbox();
      expect(inbox.hasAttribute("hidden")).toBe(false);
      expect(inbox.textContent).toContain("all caught up");
      await press("Hire");
      await press("Post a request");
      const field = dom.document.querySelector(".market-post")!.querySelector("textarea")!;
      field.focus();
      for (const count of [1, 2, 0, 1]) {
        state.pending = Array.from({ length: count }, (_, i) => submitQuote("work_" + i));
        emit("work_0");
        await settle(2_000);
        expect(dom.document.activeElement).toBe(field);
        expect(dom.document.querySelector(".market-post")!.querySelector("textarea")).toBe(field);
        expect(dom.document.querySelector('[id="market-tab-notifications"]')).toBe(tab);
        expect(tab.querySelector(".market-count")?.textContent).toBe(count ? String(count) : "");
        expect(inbox.hasAttribute("hidden")).toBe(true);
        expect(inbox.querySelectorAll(".market-wait-row")).toHaveLength(count);
        expect(dom.document.querySelectorAll(".market-nav,.market-subtitle,.market-post,.market-waiting")
          .map(el => el.getAttribute("class"))).toEqual([
            "market-nav", "market-subtitle", "market-post", ...(count ? ["market-needs market-waiting"] : []),
          ]);
      }
      await openInbox();
      expect(tab.getAttribute("aria-selected")).toBe("true");
      await press("Review");
      await press("Home");
      expect(inbox.hasAttribute("hidden")).toBe(true);
      await openInbox();
      expect(inbox.querySelector(".market-wait-details")!.hasAttribute("hidden")).toBe(false);
      expect(dom.document.querySelectorAll(".market-waiting")).toHaveLength(1);
      await press("Hire");
      expect(dom.document.querySelector(".market-post")!.querySelector("textarea")).toBe(field);
      expect(state.decides).toEqual([]);
    } finally { await view.unmount(); }
  });

  it("goes to the card that Review submission makes, but not after the person left Jobs", async () => {
    // The DOM of this test delivers its own events only.
    vi.stubGlobal("Event", MiniEvent);
    const { state } = wallet();
    state.pending = [];
    const bridge = dom.window.agenc as { marketCall: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const call = bridge.marketCall;
    let made = 0;
    let checked: () => void = () => {};
    bridge.marketCall = async (method, params) => {
      if (method === "work.list") return { ok: true, result: { held: submitQuote("held").job, jobs: [], next: null } };
      if (method !== "work.quote") return call(method, params);
      await new Promise<void>(resolve => { checked = resolve; });
      state.pending = [submitQuote(`work_${++made}`)];
      return { ok: true, result: state.pending[0] };
    };
    const view = await mount();
    const selected = () => dom.document.querySelectorAll('[role="tab"]').filter(tab => tab.getAttribute("aria-selected") === "true").map(tab => tab.getAttribute("id"));
    const inbox = dom.document.querySelector('[id="market-place-notifications"]')!;
    try {
      await press("Browse open jobs");
      await press("Review submission");
      expect(selected()).toContain("market-tab-jobs");
      await act(async () => { checked(); });
      await settle(300);
      expect(selected()).toContain("market-tab-notifications");
      expect(inbox.querySelectorAll(".market-wait-row")).toHaveLength(1);
      expect(dom.document.activeElement.getAttribute("id")).toBe("market-tab-notifications");
      // Back on Jobs, asked once more, and gone to Home while the wallet still checks.
      await act(async () => { dom.document.querySelector('[id="market-tab-jobs"]')!.dispatchEvent(new MiniEvent("click")); });
      await press("Review submission");
      await press("Home");
      await act(async () => { checked(); });
      await settle(300);
      expect(made).toBe(2);
      expect(selected()).toContain("market-tab-home");
    } finally { await view.unmount(); }
  });

  it("expires only the confirmed submission banner, including across trips away from Market", async () => {
    const { state } = wallet();
    let view = await mount();
    await press("Review");
    await press("Submit result for $0.13");
    await settle(11_000);
    expect(view.banner()).toContain(SUBMITTING);
    // The original pane's callback must also update a pane opened before the answer.
    await view.unmount();
    view = await mount();
    expect(view.banner()).toContain(SUBMITTING);
    state.job = heldJob({ status: "paid", statusText: "Paid.", resultReady: undefined });
    state.answer!({ ok: true, result: { approved: true } });
    await settle(500);
    expect(view.banner()).toContain("Result submitted.");
    await view.unmount();
    await settle(5_000);
    view = await mount();
    expect(view.banner()).toContain("Result submitted.");
    await settle(3_000);
    expect(view.banner()).toBeNull();
    await view.unmount();
    view = await mount();
    expect(view.banner()).toBeNull();
    expect(state.decides).toEqual(["work_1"]);
    await view.unmount();
  });

  it("does not dismiss a later uncertain send on the previous success timer", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Submit result for $0.13");
    state.answer!({ ok: true, result: { approved: true } });
    await settle(500);
    expect(view.banner()).toContain("Result submitted.");
    state.pending = [submitQuote("work_2")];
    emit();
    await settle(2_000);
    await press("Review");
    await press("Submit result for $0.13");
    state.answer!({ ok: false, error: { code: "NETWORK", message: PENDING } });
    await settle(11_000);
    expect(view.banner()).toContain(PENDING);
    await view.unmount();
  });

  it("says what became of the Submit after its card left, on the job's row, above Market and on the card that comes back", async () => {
    const { state, emit } = wallet();
    let view = await mount();
    expect(view.text()).toContain("Submit finished work: Write a haiku about autumn leaves");
    expect(view.text()).toContain(ROOM_RESULT_READY);
    await press("Review");
    await press("Submit result for $0.13");
    expect(state.decides).toEqual(["work_1"]);
    // The wallet answers about a minute later. Meanwhile Market reads again: the card is gone, and the job's row says
    // the Submit waits for the network, where it said "Your agent is working on this job."
    await settle(11_000);
    expect(view.text()).not.toContain("Submit finished work");
    expect(view.text()).toContain(SUBMITTING);
    expect(view.text()).not.toContain(WORKING);
    // The person goes to a chat before the answer comes.
    await view.unmount();
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: NOT_LANDED } });
    await settle(100);
    // The wallet cleared the attempt: the result waits for a Submit again, and Market comes back saying what happened.
    state.job = heldJob();
    view = await mount();
    expect(view.banner()).toContain(NOT_LANDED);
    expect(view.text()).toContain(ROOM_RESULT_READY);
    expect(view.text()).not.toContain(SUBMITTING);
    // The Submit comes back (Market's own watch asks for it), saying the last try did not go through.
    state.pending = [submitQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.text()).toContain("Submit finished work: Write a haiku about autumn leaves");
    expect(view.text()).toContain("The last try did not go through. Nothing was sent.");
    await press("Review");
    expect(dom.document.querySelectorAll("p.market-warn").map((node) => node.textContent)).toContain("The last try did not go through. Nothing was sent.");
    // Dismissed, the line goes, and stays gone when Market is opened again.
    await act(async () => { dom.document.querySelector("button.market-close")!.dispatchEvent(new MiniEvent("click")); });
    expect(view.banner()).toBeNull();
    await view.unmount();
    view = await mount();
    expect(view.banner()).toBeNull();
    await view.unmount();
  });

  it("keeps the job's row on the ready line while its Submit card runs out and is asked for again", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    const lines: string[] = [];
    for (const pending of [[submitQuote("work_1")], [], [submitQuote("work_2")], []]) {
      state.pending = pending;
      emit();
      await settle(11_000);
      lines.push(view.text().includes(ROOM_RESULT_READY) ? "ready" : view.text().includes(WORKING) ? "working" : "other");
    }
    expect(lines).toEqual(["ready", "ready", "ready", "ready"]);
    await view.unmount();
  });

  it("says a Submit the network has not confirmed yet, and the row keeps the step's line until Market knows", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Submit result for $0.13");
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: PENDING } });
    await settle(11_000);
    expect(view.banner()).toContain(PENDING);
    expect(view.text()).toContain(SUBMITTING);
    // The wallet settles it by itself once its blockhash ran out unlanded, and says so with an event.
    state.job = heldJob();
    state.pending = [submitQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.text()).not.toContain(SUBMITTING);
    expect(view.text()).toContain(ROOM_RESULT_READY);
    expect(view.text()).toContain("The last try did not go through. Nothing was sent.");
    await view.unmount();
  });
});

describe("a chat's Submit card whose yes did not go through", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps the wallet's words with the card when the chat is closed and opened again", async () => {
    const decides: unknown[] = [];
    dom.window.agenc = {
      marketCall: async (method: string, params: unknown) => {
        if (method !== "work.decide") return { ok: true, result: null };
        decides.push(params);
        return { ok: false, error: { code: "NOT_AVAILABLE", message: NOT_LANDED } };
      },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const draw = async (waiting: boolean) => {
      const container = dom.document.createElement("div");
      dom.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);
      await act(async () => { root.render(createElement(ChatWorkCard, { quote: submitQuote("work_9"), waiting, onOpenMarket: () => {} })); });
      return { text: () => (container.textContent ?? "").replace(/\s+/g, " "), unmount: () => act(async () => { root.unmount(); container.remove(); }) };
    };
    const card = await draw(true);
    // A card takes clicks once it has been on screen a moment (useCardGuard).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Submit result for $0.13")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(decides).toEqual([{ id: "work_9", approve: true }]);
    expect(card.text()).toContain(NOT_LANDED);
    await card.unmount();
    // The chat opened again: the card left the queue with its yes, and still says what became of it.
    const again = await draw(false);
    expect(again.text()).toContain(NOT_LANDED);
    expect(again.text()).not.toContain("no longer waiting for you");
    await again.unmount();
  });
});
