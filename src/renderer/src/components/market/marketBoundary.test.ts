// One row, card or place that cannot be drawn says so, and everything around it stays.
import { act, createElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "../../../../../tests/helpers/mini-dom.js";
import type { JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import type { MarketData } from "../../market.js";

let dom: MiniDom;
beforeEach(() => {
  dom = installMiniDom();
  dom.window.agenc = { marketCall: async () => ({ ok: false, error: { code: "NETWORK", message: "Not now." } }) };
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); });

async function shown(page: ReactElement, after?: (render: (next: ReactElement) => Promise<void>) => Promise<void>): Promise<string> {
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element, { onUncaughtError: () => {} });
  const render = (next: ReactElement) => act(async () => { root.render(next); });
  try {
    await render(page);
    await after?.(render);
    return dom.document.body.textContent;
  } finally { await act(async () => root.unmount()); }
}

const money = { lamports: "1000000", usdCents: 10 };
const job = (id: string, title: string, price: unknown = money): JobView => ({ id, role: "buying", kind: "hire", agentId: "a", title, request: "A haiku.", acceptance: [], price, status: "working",
  statusText: "Someone works on it.", createdAt: 1, updatedAt: 1, task: id, listing: null, provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null,
  canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null }) as unknown as JobView;

it("a job that cannot be drawn leaves the others in the list, and is drawn when it can be", async () => {
  const { MarketJobs } = await import("./MarketJobs.js");
  const list = (jobs: JobView[]) => createElement(MarketJobs, { role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    data: { overview: { agents: [], capabilities: [], network: "sandbox" }, approvals: [], buying: jobs, working: [] } as unknown as MarketData });
  const words = await shown(list([job("1", "First haiku"), job("2", "Second haiku", null), job("3", "Third haiku")]), async render => {
    const text = dom.document.body.textContent;
    for (const what of ["First haiku", "This job could not be shown.", "Third haiku"]) expect(text).toContain(what);
    await render(list([job("1", "First haiku"), job("2", "Second haiku"), job("3", "Third haiku")]));
  });
  for (const title of ["First haiku", "Second haiku", "Third haiku"]) expect(words).toContain(title);
  expect(words).not.toContain("could not be shown");
});

it("a card that cannot be drawn leaves the chat around it", async () => {
  const { ChatMarketCards, MarketChatCardsContext } = await import("./ChatMarketCard.js");
  const quote = { id: "work_1", agentId: "a", action: "claim", job: null, expiresAt: 1 } as unknown as WorkerQuote;
  const words = await shown(createElement("div", null, "What the chat says", createElement(MarketChatCardsContext.Provider, { value: { approvals: [], offerAsks: [], workAsks: [quote], workerSetup: [], chats: { work_1: "chat" },
    decide: async () => {}, decideOffer: async () => {}, openMarket() {} } }, createElement(ChatMarketCards, { sessionId: "chat" }))));
  expect(words).toContain("What the chat says");
  expect(words).toContain("A card of Market could not be shown.");
});

it("a row that waits for the person leaves the others, and a place is tried again by its button", async () => {
  const { WaitingList } = await import("./WaitingForYou.js");
  const { MarketBoundary } = await import("./MarketBoundary.js");
  const row = (key: string, title: string) => ({ key, title, meta: [], action: { label: "Look at it", run() {} } });
  const words = await shown(createElement(WaitingList, { rows: [row("1", "First"), { ...row("2", "Second"), meta: null }, row("3", "Third")] as never }));
  for (const what of ["First", "This could not be shown.", "Third"]) expect(words).toContain(what);
  let ready = false;
  const Place = () => { if (!ready) throw new Error("not yet"); return "Market is here"; };
  await shown(createElement("div", null, "Around it ", createElement(MarketBoundary, { what: "Market", children: createElement(Place) })), async () => {
    expect(dom.document.body.textContent).toContain("Around it Market could not be shown.");
    ready = true;
    await act(async () => { buttonNamed(dom, "Try again")!.dispatchEvent(new MiniEvent("click")); });
    expect(dom.document.body.textContent).toContain("Around it Market is here");
  });
});
