/**
 * 0.1.23, a mainnet test on 2026-12-03 ("Write a haiku about spring rain", from a tester's Mac): on the
 * Linux PC the person said yes to "Take job for $0.45". Market's line said "Job taken. The room will prepare a result
 * for you to submit." while the take was still under way, then only "The worker could not confirm this action.
 * Refresh the jobs before trying again."; the claim never landed. On the next take that error stood next to it for
 * 40 s. Now a new decision takes the old line away at once and says the take is under way, "Job taken" comes only
 * with the wallet's yes (once the claim is confirmed), a take the network has not confirmed is followed until Market
 * knows, and one that never reached the network says so while its card comes back by itself (agenc-protocol
 * fix/0.1.23-take-words). The Market pane itself, mounted in a minimal DOM over a pretend wallet.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money, WalletOverview, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import type { MethodResult } from "../src/vendor/agenc-wallet/protocol.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { doneWords, JOB_TAKEN, sendingWords, TAKE_NOT_SENT, TAKE_REFUSED, takeOutcomeWords } from "../src/renderer/src/components/market/takeWords.js";
import { workLaterWords } from "../src/renderer/src/components/market/workLaterWords.js";

const NOW = Date.now();
const TASK = "6cWhVbzYcPfz8vD3c2TYbVnCD7sQe4a3EowkBQx9mBqA";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const TAKING = "Taking the job. Waiting for the network to confirm.";
const OLD_ERROR = "The worker could not confirm this action. Refresh the jobs before trying again.";
const LAST_TRY = "The last try did not go through. Nothing was sent.";

function takenJob(patch: Partial<JobView> = {}): JobView {
  return {
    id: `earn_agent_codex_${TASK}`, role: "working", kind: "request", agentId: "agent_codex", title: "Write a haiku about spring rain",
    request: "Write a haiku about spring rain.", acceptance: [], price: usd(45), status: "working", statusText: "Your agent is working on this job.",
    createdAt: NOW - 60_000, updatedAt: NOW - 30_000, task: TASK, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false,
    canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false,
    firstRecordCost: null, receiptUrl: null, error: null, marketplaceDeadline: Math.floor(NOW / 1000) + 7200,
    ...patch,
  } as JobView;
}
const takingRow = () => takenJob({ sending: "claim", statusText: TAKING });

function takeQuote(id: string, lastTry?: WorkerQuote["lastTry"]): WorkerQuote {
  return {
    id, agentId: "agent_codex", action: "claim", charge: usd(45), dailyRemaining: usd(500), expiresAt: NOW + 300_000,
    flows: [{ label: "Claim deposit", from: "Agent1111111111111111111111111111111111111111", to: "Claim111111111111111111111111111111111111111", amount: usd(5) }],
    balances: [{ account: "Agent1111111111111111111111111111111111111111", net: usd(-45) }],
    ...(lastTry && { lastTry }),
    job: {
      task: TASK, title: "Write a haiku about spring rain", brief: "Write a haiku about spring rain.", request: "Write a haiku about spring rain.",
      criteria: [], direct: false, contest: false, selectionDeadline: null, buyer: "Buyer11111111111111111111111111111111111111", worker: "Agent1111111111111111111111111111111111111111",
      treasury: "Treasury1111111111111111111111111111111111111", reward: usd(45), payout: usd(43), deposit: usd(5), rent: usd(12), recordRent: usd(0),
      futureRent: usd(12), feeReserve: usd(1), networkFee: usd(1), modelBudgetCents: 40, deadline: Math.floor(NOW / 1000) + 7200, reviewSeconds: 3600,
      releaseBy: null, releaseWindow: null, expiresAt: null, depositReturns: null, resultHash: null, resultBytes: null, preview: null,
      canSubmit: false, canRelease: false,
    } as unknown as WorkerQuote["job"],
  };
}

function usdcClaim(): WorkerQuote {
  const token = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: "0", usdCents: Number(units) / 10_000 });
  const quote = takeQuote("work_claude");
  const rent = { lamports: "852325", usdCents: 13 };
  return { ...quote, dailyRemaining: usd(0), charge: rent, flows: [], balances: [],
    job: { ...quote.job, reward: token("1000000"), payout: token("950000"), deposit: token("300000"), rent } };
}

function overview(): WalletOverview {
  return {
    network: "mainnet", capabilities: ["earn-finishing", "chosen-work"],
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0), solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: NOW, upToDate: true }, postCost: null,
    agents: [{
      id: "agent_codex", name: "Codex", scope: null, budgetCents: 500, address: "Agent1111111111111111111111111111111111111111",
      balance: usd(300), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
      policy: { askAboveCents: 500, refill: { enabled: true, topUpToCents: 1, perDayCents: 500 } },
      earn: { enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(100), offers: [], offer: null,
        offerCost: null, wordsCost: null, retired: false, retire: null, chooseOpenJobs: true, heldChosenJob: false },
      createdAt: NOW - 86_400_000,
    }] as unknown as WalletOverview["agents"],
  };
}

describe("the words for a take while it goes through (0.1.23)", () => {
  it("says the step while it goes through and Job taken only for a confirmed claim", () => {
    expect(sendingWords("claim")).toBe(TAKING);
    expect(sendingWords("submit")).toBe("Submitting. Waiting for the network to confirm.");
    expect(sendingWords("release")).toBe("Giving the job back. Waiting for the network to confirm.");
    expect(sendingWords("release", true)).toBe("Closing the overdue job. Waiting for the network to confirm.");
    expect(doneWords("claim")).toBe(JOB_TAKEN);
    const take = { agentId: "agent_codex", task: TASK };
    // Nothing known yet, and the take waiting for the network on its row: never "taken".
    expect(takeOutcomeWords(take, { working: [], workAsks: [] })).toBeNull();
    expect(takeOutcomeWords(take, { working: [takingRow()] })).toBeNull();
    // Held with no step waiting: the claim is confirmed.
    expect(takeOutcomeWords(take, { working: [takenJob()] })).toBe(JOB_TAKEN);
    // Another agent's job, or another job, says nothing about this take.
    expect(takeOutcomeWords(take, { working: [takenJob({ agentId: "agent_other" })] })).toBeNull();
    // Its card back after a try that did not go through: the take's own words.
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2", "not_landed")] })).toBe(TAKE_NOT_SENT);
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2", "failed")] })).toBe(TAKE_REFUSED);
    expect(takeOutcomeWords(take, { working: [], workAsks: [takeQuote("work_2")] })).toBeNull();
    // A chat's card that left the queue says what became of its job only once no step waits for the network.
    expect(workLaterWords("claim", takenJob({ status: "problem", sending: "claim", statusText: TAKING }), NOW)).toBeNull();
    expect(workLaterWords("claim", takenJob({ status: "delivered" }), NOW)).toContain("Job taken.");
    for (const words of [TAKING, JOB_TAKEN, TAKE_NOT_SENT, TAKE_REFUSED, sendingWords("release", true)]) expect(words).not.toMatch(/—|\breal\b/i);
  });
});

describe("Market's line while a take goes through", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  const settle = (ms = 60) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The pretend wallet: the Take card that waits, the agent's jobs, and a yes that answers when the test says. */
  function wallet() {
    const state = { jobs: [] as JobView[], pending: [takeQuote("work_1")] as WorkerQuote[], decides: [] as string[],
      overview: overview(), slow: false, chats: {} as Record<string, string>, lists: 0, slowQuote: false,
      page: { jobs: [usdcClaim().job], held: null, next: null } as MethodResult<"work.list">,
      overviewReads: 0, pendingReads: 0, slowList: false,
      roomFailure: "", checks: [] as string[],
      answer: null as null | ((reply: { ok: boolean; result?: unknown; error?: { code: string; message: string } }) => void) };
    const listeners: Array<(event: { type: string }) => void> = [];
    const emit = (event: { type: string; approvalId?: string } = { type: "overview" }) => { for (const listener of listeners) listener(event); };
    dom.window.agenc = {
      timeline: true,
      marketState: async () => ({ status: "ready", network: "mainnet", message: null, practiceAvailable: false, agentId: "agent_codex" }),
      onMarketState: () => () => {},
      onMarketEvent: (callback: (event: { type: string }) => void) => { listeners.push(callback); return () => {}; },
      marketOfferAsks: async () => [],
      marketChatCards: async () => state.chats,
      marketCall: async (method: string, params: Record<string, unknown>) => {
        switch (method) {
          case "overview":
            state.overviewReads++;
            return state.slow ? new Promise(() => {}) : { ok: true, result: state.overview };
          case "work.list":
            if (params.checkRoom) state.checks.push(params.task ? String(params.task) : "list");
            state.lists++;
            if (state.slowList) return new Promise(() => {});
            return { ok: true, result: state.page };
          case "work.quote":
            if (params.checkRoom) state.checks.push(String(params.task));
            if (state.roomFailure) return { ok: false, error: { code: "NOT_ALLOWED", message: state.roomFailure, retryable: true } };
            if (state.slowQuote) return new Promise(() => {});
            state.pending = [usdcClaim()];
            emit({ type: "approval", approvalId: state.pending[0]!.id });
            return { ok: true, result: state.pending[0] };
          case "approvals.page": return { ok: true, result: { entries: [] } };
          case "jobs.list": return { ok: true, result: { jobs: params.role === "working" ? state.jobs : [], next: null } };
          case "activity.list": return { ok: true, result: { activity: [] } };
          case "work.pending":
            state.pendingReads++;
            return { ok: true, result: state.pending };
          case "work.decide": {
            state.decides.push(String(params.id));
            // As the wallet does: the card leaves the list before the send, and once the claim is written ahead the
            // job's row says the take waits for the network.
            state.pending = state.pending.filter((quote) => quote.id !== params.id);
            state.jobs = [takingRow()];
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
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await settle(100);
  };
  /** An earlier decision's error, kept above Market as 0.1.23 keeps it until dismissed. */
  const oldError = async () => (await import("../src/renderer/src/components/market/openJobsMemory.js")).keepMarketNotice(OLD_ERROR);

  it("shows Claude Code's USDC card in its own chat and in Market while balances wait", async () => {
    const { state, emit } = wallet();
    state.pending = [];
    let visible = true;
    Object.assign(dom.window.agenc, { windowVisible: () => visible });
    const panel = await mount();
    state.slow = true;
    const { createRoot } = await import("react-dom/client");
    const { ChatMarketCards, MarketChatCardsContext } = await import("../src/renderer/src/components/market/ChatMarketCard.js");
    const { useMarketApprovals } = await import("../src/renderer/src/market.js");
    function Chat() {
      const cards = useMarketApprovals(true);
      return createElement(MarketChatCardsContext.Provider, { value: { ...cards, openMarket: () => {} } },
        createElement(ChatMarketCards, { sessionId: "oa-claude", at: "user-1", userIds: ["user-1"], last: true }));
    }
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(Chat)); });
    const claim = usdcClaim();
    state.pending = [claim];
    await act(async () => { emit({ type: "approval", approvalId: claim.id }); });
    // The wallet emits first. The tool records the chat only once it has the answer.
    expect(container.textContent).not.toContain("0.30 USDC");
    state.chats = { [claim.id]: "oa-claude" };
    await settle(3_500);
    for (const amount of ["1.00 USDC", "0.95 USDC", "0.30 USDC", "0.000852325 SOL"]) expect(container.textContent).toContain(amount);
    expect(panel.text()).toContain("Take a job: Write a haiku about spring rain");
    expect(state.decides).toEqual([]);
    // A second quote, with the window covered by another app. Its mapping arrives after the wallet event.
    visible = false;
    const second = { ...claim, id: "work_second", job: { ...claim.job, title: "Write a second haiku" } };
    state.pending = [second];
    await act(async () => { emit({ type: "approval", approvalId: second.id }); });
    state.chats = { ...state.chats, [second.id]: "oa-claude" };
    await act(async () => { emit({ type: "approval", approvalId: second.id }); });
    await settle(2_500);
    expect(container.querySelector('[data-chat-market-card="work_second"]')?.textContent).toContain("second haiku");
    expect(panel.text()).toContain("Take a job: Write a second haiku");
    visible = true;
    await press("Take job, put down 0.30 USDC + 0.000852325 SOL from Codex's own money");
    expect(state.decides).toEqual([second.id]);
    await act(async () => { root.unmount(); container.remove(); });
    await panel.unmount();
  });

  it("places only a matching live quote back in its chat after the host map is lost", async () => {
    const { state, emit } = wallet();
    const { noteChatCardAway } = await import("../src/renderer/src/components/market/chatCardRecords.js");
    const quote = state.pending[0]!;
    noteChatCardAway("oa-claude", { id: quote.id, action: "claim", job: takenJob().id,
      title: "An earlier claim", expiresAt: quote.expiresAt });
    const { useMarketApprovals } = await import("../src/renderer/src/market.js");
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(container as unknown as Element);
    function Session() {
      const { workAsks, chats } = useMarketApprovals(true);
      return workAsks.map(card => chats[card.id] ?? "unmapped").join();
    }
    await act(async () => root.render(createElement(Session)));
    try {
      expect(container.textContent).toBe("oa-claude");
      state.pending = [{ ...quote, expiresAt: quote.expiresAt + 1 }];
      emit({ type: "approval", approvalId: quote.id });
      await settle(2_100);
      expect(container.textContent).toBe("unmapped");
      state.chats = { [quote.id]: "oa-new" };
      emit({ type: "approval", approvalId: quote.id });
      await settle(2_100);
      expect(container.textContent).toBe("oa-new");
      state.pending = [];
      emit({ type: "approval", approvalId: quote.id });
      await settle(2_100);
      expect(container.textContent).toBe("");
      expect(state.decides).toEqual([]);
    } finally { await act(async () => root.unmount()); }
  });

  it("uses the ready snapshot and accepts newer wallet state while a balance read hangs", async () => {
    const { state } = wallet();
    state.slow = true;
    state.jobs = [takenJob()];
    const { useMarketPanel } = await import("../src/renderer/src/market.js");
    const { createRoot } = await import("react-dom/client");
    const ready = { status: "ready", network: "mainnet", panelOverview: state.overview };
    let push!: (value: typeof ready) => void;
    let finish!: (value: object) => void;
    Object.assign(dom.window.agenc, {
      marketState: () => new Promise(resolve => { finish = resolve; }),
      onMarketState: (listener: typeof push) => { push = listener; return () => {}; },
    });
    const container = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(container as unknown as Element);
    function Panel() {
      const { host, data } = useMarketPanel();
      return [host.status, data?.working.length, data?.workAsks?.length, String(data?.overview.agents[0]?.earn.enabled)].join(" ");
    }
    await act(async () => { root.render(createElement(Panel)); });
    try {
      await act(async () => { push(ready); });
      await act(async () => { finish({ status: "starting", network: "mainnet" }); });
      expect(container.textContent).toBe("ready 1 1 true");
      const next = overview();
      next.agents[0]!.earn.enabled = false;
      await act(async () => { push({ ...ready, panelOverview: next }); });
      expect(container.textContent).toBe("ready 1 1 false");
      expect(state.overviewReads).toBe(1);
    } finally { await act(async () => root.unmount()); }
  });

  it("opens on a ready wallet under cover without a new balance read or an idle poll", async () => {
    const { state } = wallet();
    state.slow = true;
    Object.assign(dom.window.agenc, {
      windowVisible: () => false,
      marketState: async () => ({ status: "ready", network: "mainnet", agentId: "agent_codex", panelOverview: state.overview }),
    });
    const panel = await mount();
    try {
      expect(panel.text()).not.toContain("opening market");
      expect(panel.text()).toContain("Take a job: Write a haiku about spring rain");
      await settle(65_000);
      expect(state.overviewReads).toBe(0);
      expect(state.pendingReads).toBe(1);
    } finally { await panel.unmount(); }
  });

  it("reads local cards immediately on return during a hung balance check", async () => {
    const { state } = wallet();
    state.pending = [];
    const panel = await mount();
    try {
      state.slow = true;
      await settle(20_000);
      Object.assign(dom.document, { hidden: true });
      await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
      state.pending = [usdcClaim()];
      Object.assign(dom.document, { hidden: false });
      await act(async () => { dom.document.dispatchEvent(new MiniEvent("visibilitychange")); });
      await settle(250);
      expect(panel.text()).toContain("Take a job: Write a haiku about spring rain");
      expect(state.overviewReads).toBe(2);
      expect(state.decides).toEqual([]);
    } finally { await panel.unmount(); }
  });

  it("keeps the normal work queue on the panel's overview schedule", async () => {
    const { state } = wallet();
    state.pending = [];
    const panel = await mount();
    const { overviewReads, pendingReads } = state;
    await settle(61_000);
    expect(state.overviewReads - overviewReads).toBe(3);
    expect(state.pendingReads - pendingReads).toBe(3);
    expect(state.lists).toBe(0);
    await panel.unmount();
  });

  it("shows Checking jobs… while the list is loading", async () => {
    const { state } = wallet();
    state.pending = [];
    state.slowList = true;
    const panel = await mount();
    await press("Browse open jobs");
    expect(buttonNamed(dom, "Checking jobs…")).toBeDefined();
    await panel.unmount();
  });

  it("shows a failed room check on an empty page and checks again without taking a job", async () => {
    const { state } = wallet();
    state.pending = [];
    const reason = "The job room could not reach Desktop.";
    state.page = { jobs: [], held: null, next: null, roomFailure: reason } as MethodResult<"work.list">;
    const panel = await mount();
    await press("Browse open jobs");
    expect(panel.text()).toContain(reason);
    expect(panel.text()).not.toContain("No eligible jobs");
    state.page = { jobs: [usdcClaim().job], held: null, next: null };
    await press("Check again");
    expect(state.checks).toEqual(["list"]);
    expect(panel.text()).not.toContain(reason);
    expect(buttonNamed(dom, "Review claim")).toBeTruthy();
    expect(state.decides).toEqual([]);
    await panel.unmount();
  });

  it("shows the refusal next to the selected claim and checks only that quote again", async () => {
    const { state } = wallet();
    state.pending = [];
    state.page.jobs.push({ ...usdcClaim().job, task: "second", title: "Another job" });
    const reason = "The job room could not reach Desktop.";
    state.roomFailure = reason;
    const panel = await mount();
    await press("Browse open jobs");
    await press("Review claim");
    expect(panel.text().indexOf(reason)).toBeGreaterThan(-1);
    expect(panel.text().indexOf(reason)).toBeLessThan(panel.text().indexOf("Another job"));
    state.roomFailure = "";
    await press("Check again");
    expect(state.checks).toEqual([TASK]);
    expect(panel.text()).not.toContain(reason);
    expect(state.decides).toEqual([]);
    expect(state.pending).toHaveLength(1);
    await panel.unmount();
  });

  it("keeps the task address for a retry of the room check on a saved result", async () => {
    const { state } = wallet();
    state.pending = [];
    const reason = "The selected agent needs its job room login.";
    const { keepOpenJobs } = await import("../src/renderer/src/components/market/openJobsMemory.js");
    keepOpenJobs(state.overview.agents[0]!, {
      page: { jobs: [], held: null, next: null, eligibility: { task: TASK, code: "room", message: reason, retryable: true } },
      eligibility: reason, short: undefined, address: TASK, balanceRead: null,
    });
    const panel = await mount();
    expect(panel.text()).toContain(reason);
    await press("Check again");
    expect(state.checks).toEqual([TASK]);
    expect(buttonNamed(dom, "Review claim")).toBeTruthy();
    expect(state.decides).toEqual([]);
    await panel.unmount();
  });

  it("shows a missing USDC deposit without offering a SOL transfer for it", async () => {
    const { state } = wallet();
    state.pending = [];
    state.page = { jobs: [], held: null, next: null, shortOfUsdc: { jobs: 2, add: "0.000001 USDC" } };
    const panel = await mount();
    await press("Browse open jobs");
    expect(panel.text()).toContain("Add at least 0.000001 USDC");
    expect(panel.text()).not.toContain("No eligible jobs");
    expect(panel.text()).not.toContain("Review exact transfer");
    state.page = { ...state.page, shortOfMoney: { jobs: 1, needs: usd(10), add: "$0.10" } };
    await press("Refresh jobs");
    expect(panel.text()).toContain("Add at least 0.000001 USDC");
    expect(panel.text()).toContain("Codex needs $0.10 more");
    expect(buttonNamed(dom, "Review exact transfer")).toBeTruthy();
    expect(state.decides).toEqual([]);
    await panel.unmount();
  });

  it("keeps browsing available after the daily amount runs out while a claim quote waits", async () => {
    const { state } = wallet();
    state.pending = [];
    const agent = state.overview.agents[0]!;
    agent.name = "Claude Code";
    agent.earn.workDailyEmpty = true;
    const panel = await mount();
    await press("Browse open jobs");
    expect(panel.text()).toContain("0.30 USDC");
    state.slowQuote = true;
    await press("Review claim");
    expect(buttonNamed(dom, "Checking claim…")).toBeDefined();
    await press("Refresh jobs");
    expect(state.lists).toBe(2);
    expect(panel.text()).toContain("Nothing is left of its amount for today.");
    expect(panel.text()).not.toContain("may not spend by itself");
    expect(state.decides).toEqual([]);
    await panel.unmount();
  });

  it("allows a one-job yes for the exact USDC claim above today's amount", async () => {
    const { state } = wallet();
    state.pending = [];
    const agent = state.overview.agents[0]!;
    agent.budgetCents = agent.policy.refill.perDayCents = 0;
    agent.earn.workDailyEmpty = true;
    const panel = await mount();
    expect(panel.text()).toContain("This agent may not spend by itself.");
    expect(panel.text()).not.toContain("Nothing is left of its amount");
    await press("Browse open jobs");
    await press("Review claim");
    await press("Review");
    expect(panel.text()).toContain("Your yes covers it for this job only.");
    expect(panel.text()).toContain("0.000852325 SOL");
    expect(state.decides).toEqual([]);
    await press("Take job, put down 0.30 USDC + 0.000852325 SOL from Codex's own money");
    expect(state.decides).toEqual(["work_claude"]);
    await panel.unmount();
  });

  it("takes an old error away when the take starts, never says Job taken before the wallet's yes, and says it after", async () => {
    const { state } = wallet();
    await oldError();
    const view = await mount();
    expect(view.banner()).toContain(OLD_ERROR);
    expect(view.text()).toContain("Take a job: Write a haiku about spring rain");
    await press("Review");
    await press("Take job, put down $0.45");
    expect(state.decides).toEqual(["work_1"]);
    // At once: the take is under way, in place of the old error.
    expect(view.banner()).toContain(TAKING);
    expect(view.banner()).not.toContain(OLD_ERROR);
    // About 40 s of mainnet: Market reads again meanwhile, the row says the take waits for the network, and nothing
    // says "Job taken".
    for (let i = 0; i < 4; i++) {
      await settle(11_000);
      expect(view.banner()).toContain(TAKING);
      expect(view.text()).not.toContain("Job taken");
      expect(view.text()).not.toContain(OLD_ERROR);
    }
    // The wallet's yes comes once the claim is confirmed.
    state.jobs = [takenJob()];
    state.answer!({ ok: true, result: { approved: true } });
    await settle(100);
    expect(view.banner()).toContain(JOB_TAKEN);
    await view.unmount();
  });

  it("follows a take the network has not confirmed, and says Job taken only once its claim is held", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Take job, put down $0.45");
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: TAKING } });
    await settle(11_000);
    expect(view.banner()).toContain(TAKING);
    expect(view.text()).not.toContain("Job taken");
    // Still waiting for the network: the same line, also after Market reads again and while Market is away.
    emit();
    await settle(11_000);
    expect(view.banner()).toContain(TAKING);
    await view.unmount();
    // The wallet's own look finds the claim landed: the job is held with no step waiting.
    state.jobs = [takenJob()];
    const again = await mount();
    await settle(11_000);
    expect(again.banner()).toContain(JOB_TAKEN);
    await again.unmount();
  });

  it("says a take that never reached the network did not go through, and its card comes back by itself", async () => {
    const { state, emit } = wallet();
    const view = await mount();
    await press("Review");
    await press("Take job, put down $0.45");
    // Nothing was sent: the wallet cleared it, so there is no row, and it offers the take again by itself.
    state.jobs = [];
    state.answer!({ ok: false, error: { code: "NOT_AVAILABLE", message: TAKE_NOT_SENT } });
    await settle(100);
    expect(view.banner()).toContain(TAKE_NOT_SENT);
    state.pending = [takeQuote("work_2", "not_landed")];
    emit();
    await settle(11_000);
    expect(view.banner()).toContain(TAKE_NOT_SENT);
    expect(view.text()).toContain("Take a job: Write a haiku about spring rain");
    expect(view.text()).toContain(LAST_TRY);
    expect(view.text()).not.toContain("Job taken");
    // The next yes takes the line away at once and says the take is under way.
    await press("Review");
    await press("Take job, put down $0.45");
    expect(state.decides).toEqual(["work_1", "work_2"]);
    expect(view.banner()).toContain(TAKING);
    state.jobs = [takenJob()];
    state.answer!({ ok: true, result: { approved: true } });
    await settle(100);
    expect(view.banner()).toContain(JOB_TAKEN);
    await view.unmount();
  });
});

describe("a chat's Take card while its yes goes through", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("says the take is under way, never Job taken, until the wallet's yes", async () => {
    let answer: ((reply: { ok: boolean; result?: unknown }) => void) | null = null;
    dom.window.agenc = {
      marketCall: async (method: string) => method === "work.decide"
        ? new Promise((resolve) => { answer = resolve; })
        : { ok: true, result: null },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(ChatWorkCard, { quote: takeQuote("work_9"), waiting: true, onOpenMarket: () => {} })); });
    const text = () => (container.textContent ?? "").replace(/\s+/g, " ");
    // A card takes clicks once it has been on screen a moment (useCardGuard).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Take job, put down $0.45")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(text()).toContain(TAKING);
    expect(text()).not.toContain("Job taken");
    await act(async () => { answer!({ ok: true, result: { approved: true } }); await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(text()).toContain(JOB_TAKEN);
    await act(async () => { root.unmount(); container.remove(); });
  });

  it("keeps a take the network has not confirmed as under way, and says Job taken once its job is held", async () => {
    dom.window.agenc = {
      marketCall: async (method: string) => method === "work.decide"
        ? { ok: false, error: { code: "NOT_AVAILABLE", message: TAKING } }
        : { ok: true, result: null },
    };
    const { createRoot } = await import("react-dom/client");
    const { ChatWorkCard } = await import("../src/renderer/src/components/market/ChatWorkCards.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const draw = (waiting: boolean, job?: JobView) => act(async () => {
      root.render(createElement(ChatWorkCard, { quote: takeQuote("work_8"), waiting, onOpenMarket: () => {}, ...(job && { job }) }));
    });
    const text = () => (container.textContent ?? "").replace(/\s+/g, " ");
    await draw(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
    await act(async () => { buttonNamed(dom, "Take job, put down $0.45")!.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    // The card left the queue with its yes; its job waits for the network.
    await draw(false, takingRow());
    expect(text()).toContain(TAKING);
    expect(text()).not.toContain("Job taken");
    // The claim landed: the job is held with no step waiting.
    await draw(false, takenJob());
    expect(text()).toContain(JOB_TAKEN);
    await act(async () => { root.unmount(); container.remove(); });
  });
});
