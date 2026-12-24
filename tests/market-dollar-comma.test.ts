// A dollar amount as a person writes it. A comma parts thousands, or stands before the cents as in most of Europe: "1,50"
// is 1.50, and never 150 dollars. The amount a day an agent may spend by itself is kept as typed.
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MarketHome } from "../src/renderer/src/components/market/MarketHome.js";
import { parseDollars, type MarketData } from "../src/renderer/src/market.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ["1.50", 150], ["$1.50", 150], ["1.5", 150], ["1.", 100], [".5", 50], ["0", 0], ["10", 1_000], ["9999999.99", 999_999_999],
  ["1,000", 100_000], ["$1,234.50", 123_450], ["12,345.6", 1_234_560], ["1,234,567", 123_456_700], ["1 000", 100_000],
  ["1,50", 150], ["1,5", 150], ["0,50", 50], ["12,5", 1_250], ["1,", 100], [",50", 50], ["1234,56", 123_456], ["1 000,50", 100_050],
  ["0,500", null], ["1,2,3", null], ["1,0000", null], ["1.234,56", null], ["1,23.4", null], ["", null], [".", null], [",", null],
  ["1.505", null], ["-1", null], ["one", null],
] as const)("reads %s as %s cents", (text, cents) => { expect(parseDollars(text)).toBe(cents); });

it("sets the amount a day that was typed, and none for a text that is no amount", async () => {
  const none = { lamports: "0", usdCents: 0 };
  const data = {
    overview: {
      network: "sandbox", main: { address: "Main".padEnd(44, "1"), balance: none, balanceKnown: true, spent: none }, held: none,
      agents: [{
        id: "agent_1", name: "My assistant", scope: null, budgetCents: 0, address: "Agent".padEnd(44, "1"), balance: none, balanceKnown: true,
        held: none, spent: none, earned: none, policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
        earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: none, offers: [], offer: null, offerCost: null, wordsCost: null, retired: false, retire: null },
        createdAt: Date.UTC(2026, 10, 1),
      }],
      solUsd: 100, pendingApprovals: 0, offline: false, earning: "off", backup: { at: null, upToDate: false }, postCost: null,
    },
    approvals: [], buying: [], working: [], activity: [],
  } as unknown as MarketData;
  const dom = installMiniDom();
  const set: unknown[] = [];
  dom.window.agenc = { marketCall: async (method: string, params: unknown) => {
    if (method === "agents.setBudget") set.push(params);
    return { ok: true, result: {} };
  } };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  await act(async () => root.render(createElement(MarketHome, {
    data, practice: true, practiceAvailable: true, chatAgentId: "agent_1", projects: [], fee: null, onWantFee() {}, onNotice() {}, refresh() {},
  })));
  const other = async () => act(async () => {
    const choice = dom.document.querySelector('select[aria-label="What My assistant may spend on its own"]')!;
    choice.value = "other";
    choice.dispatchEvent(new MiniEvent("change"));
  });
  const type = async (text: string) => act(async () => {
    const field = dom.document.querySelectorAll(".market-dollar").find(one => one.textContent.includes("Amount a day"))!.querySelector("input")!;
    // A browser gives a field without a type the type "text". React listens to nothing else here.
    Object.assign(field, { type: "text", value: text });
    field.dispatchEvent(new MiniEvent("input"));
  });
  const press = async () => act(async () => { buttonNamed(dom, "Set")!.dispatchEvent(new MiniEvent("click")); });
  await other();
  await type("1,2,3");
  await press();
  expect(set).toEqual([]);
  expect(buttonNamed(dom, "Set")!.hasAttribute("disabled")).toBe(true);
  for (const [text, perDayCents] of [["1,50", 150], ["1.50", 150], ["1,000", 100_000]] as const) {
    await other();
    await type(text);
    expect(buttonNamed(dom, "Set")!.hasAttribute("disabled")).toBe(false);
    await press();
    expect(set.pop()).toEqual({ agentId: "agent_1", perDayCents });
  }
  await act(async () => root.unmount());
});
