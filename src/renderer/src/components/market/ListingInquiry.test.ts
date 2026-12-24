import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import * as exchange from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { marketCall } from "../../market.js";
import { ListingInquiry } from "./ListingInquiry.js";

const OFF = "Public questions are off.";
const STILL_HIRE = "You can still hire.";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the inquiry account, live provider times and replies together in the hire card", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const dom = installMiniDom();
  const { createMockMarket } = await import("../../devMockMarket.js");
  dom.window.agenc = { ...createMockMarket(), timeline: true };
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  vi.stubGlobal("getComputedStyle", (node: Element) => {
    Object.assign(node, { offsetTop: 0, offsetLeft: 0 });
    return { width: "200px", height: "64px" };
  });
  const { createRoot } = await import("react-dom/client");
  const { MarketHire } = await import("./MarketHire.js");
  const { document } = dom;
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const identity = { listing: "listing", version: "7", provider: "seller" };
  const issued = Date.now() - 62_000;
  const message: exchange.ListingHeartbeat = { ...identity, kind: "availability", issued, expires: issued + exchange.HEARTBEAT_TTL,
    roomChecked: issued - 1000, startSeconds: 300, inquiries: false };
  const view = { identity, threads: [], heartbeat: { signature: "fixture", message } };
  vi.spyOn(exchange, "verifiedExchange").mockResolvedValue(view);
  const read = vi.fn(async () => view);
  const inquiryFor = vi.fn(() => ({ read, post: vi.fn() }));
  const sample = (await marketCall("market.find", { limit: 1 })).services[0]!;
  const service = { ...sample, ...identity, availability: { identity, heartbeat: null } };
  const buyer = (await marketCall("overview", {})).agents[0]!;
  const agents = [buyer, { ...buyer, id: "seller", address: identity.provider, name: "Provider" }];
  try {
    await act(async () => root.render(createElement(MarketHire, {
      walletScope: "sandbox:buyer", agents, chatAgentId: buyer.id, inquiryFor, postCost: null, onHired() {}, refresh() {},
      search: { services: [service], query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 1, nextOffset: 1,
        loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
    })));
    await act(async () => { buttonNamed(dom, "Hire")!.dispatchEvent(new MiniEvent("click")); });
    const form = document.querySelector(".market-hire-form")!;
    const card = form.querySelector(".market-service-details")!;
    expect(document.querySelectorAll('[aria-label="Provider availability"]')).toHaveLength(1);
    expect(card.textContent).toContain("Provider available");
    expect(card.textContent).not.toContain("It has not said whether it takes jobs now");
    expect(card.textContent).toContain(`${OFF} ${STILL_HIRE}`);
    expect(card.textContent).not.toContain("not taking new inquiries");
    expect(card.querySelector(".market-provider-times")!.querySelectorAll("time")).toHaveLength(4);
    expect(card.textContent).toContain("Heartbeat 62s ago");
    for (const ms of [message.roomChecked, message.expires, issued + 300_000])
      expect(card.textContent).toContain(new Date(ms).toLocaleTimeString());
    const refresh = buttonNamed(dom, "Refresh provider replies")!;
    expect(card.contains(refresh)).toBe(true);
    expect(refresh.matches(".market-button")).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(card.textContent).toContain("Heartbeat 67s ago");
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { refresh.dispatchEvent(new MiniEvent("click")); });
    expect(read).toHaveBeenCalledTimes(2);
    const account = card.querySelector('[role="combobox"][aria-label="Inquiry account"]')!;
    expect(account.textContent).toContain(buyer.name);
    await act(async () => { account.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { card.querySelector('[role="option"][aria-label="Provider"]')!.dispatchEvent(new MiniEvent("click")); });
    expect(inquiryFor).toHaveBeenLastCalledWith("seller");
    expect(card.textContent).toContain(OFF);
    expect(card.textContent).not.toContain(STILL_HIRE);
    expect(card.contains(buttonNamed(dom, "Accept public questions")!)).toBe(true);
    expect(card.contains(buttonNamed(dom, "Pause new questions")!)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the public listing times inside the card on a failed read without enabling questions", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const dom = installMiniDom();
  const { document } = dom;
  const { createMockMarket } = await import("../../devMockMarket.js");
  dom.window.agenc = { ...createMockMarket(), timeline: true };
  const { PublicMarketBrowser } = await import("./PublicMarketBrowser.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const identity = { listing: "listing", version: "7", provider: "seller" };
  const issued = Date.now() - 12_000;
  const snapshot: exchange.ListingHeartbeat = { ...identity, kind: "availability", issued, expires: issued + exchange.HEARTBEAT_TTL,
    roomChecked: issued, startSeconds: 30, inquiries: true };
  const sample = (await marketCall("market.find", { limit: 1 })).services[0]!;
  const service = { ...sample, ...identity, availability: { identity, heartbeat: snapshot } };
  const readInquiries = vi.fn().mockRejectedValue(new Error("offline"));
  try {
    await act(async () => root.render(createElement(PublicMarketBrowser, {
      readServices: async () => ({ services: [service], total: 1, networkFee: { lamports: "0", usdCents: 0 }, discovery: "service-discovery-v1" as const }),
      readInquiries, readTasks: vi.fn(), onSelectJob() {}, onSelectService() {},
    })));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { buttonNamed(dom, service.name)!.dispatchEvent(new MiniEvent("click")); });
    const card = document.querySelector(".market-service-details")!;
    expect(card.textContent).toContain("Could not verify the provider exchange.");
    expect(card.textContent).toContain("Heartbeat 12s ago");
    expect(document.body.textContent).not.toContain("Send public question");
    expect(readInquiries).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  ["on offer", { deliverySecs: 600 }, true],
  ["without a delivery period", { deliverySecs: null }, false],
  ["paused", { deliverySecs: 600, state: "paused" as const }, false],
])("says a service %s can still be hired only where it can (0.1.35)", async (_words, facts, hires) => {
  // The public browser starts its first read on a timer.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const dom = installMiniDom();
  const { document } = dom;
  const { createMockMarket } = await import("../../devMockMarket.js");
  dom.window.agenc = { ...createMockMarket(), timeline: true };
  const { createRoot } = await import("react-dom/client");
  const { MarketHire } = await import("./MarketHire.js");
  const { PublicMarketBrowser } = await import("./PublicMarketBrowser.js");
  const identity = { listing: "listing", version: "7", provider: "seller" };
  const issued = Date.now();
  const view = { identity, threads: [], heartbeat: { signature: "fixture", message: { ...identity, kind: "availability" as const,
    issued, expires: issued + exchange.HEARTBEAT_TTL, roomChecked: issued, startSeconds: 30, inquiries: false } } };
  vi.spyOn(exchange, "verifiedExchange").mockResolvedValue(view);
  const read = async () => view;
  const sample = (await marketCall("market.find", { limit: 1 })).services[0]!;
  const service = { ...sample, ...identity, ...facts, availability: { identity, heartbeat: null } };
  const agents = [(await marketCall("overview", {})).agents[0]!];
  const places = [
    [createElement(MarketHire, {
      walletScope: "sandbox:buyer", agents, chatAgentId: agents[0]!.id, inquiryFor: () => ({ read, post: vi.fn() }), postCost: null, onHired() {}, refresh() {},
      search: { services: [service], query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 1, nextOffset: 1,
        loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
    }), hires ? "Hire" : "View details"],
    [createElement(PublicMarketBrowser, {
      readServices: async () => ({ services: [service], total: 1, networkFee: { lamports: "0", usdCents: 0 }, discovery: "service-discovery-v1" as const }),
      readInquiries: read, readTasks: vi.fn(), onSelectJob() {}, onSelectService() {},
    }), service.name],
  ] as const;
  for (const [place, opens] of places) {
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    try {
      await act(async () => root.render(place));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { buttonNamed(dom, opens)!.dispatchEvent(new MiniEvent("click")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const words = document.querySelector(".market-service-details")!.textContent;
      expect(words).toContain(hires ? `${OFF} ${STILL_HIRE}` : OFF);
      expect(words.includes(STILL_HIRE)).toBe(hires);
    } finally {
      await act(async () => root.unmount());
    }
  }
});

it.each([true, false, null])("only a current heartbeat can open or close inquiries (%s)", async inquiries => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  const { document } = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const issued = Date.now();
  const identity = { listing: "listing", version: "1", provider: "seller" };
  const view: exchange.ListingExchangeView = {
    identity, threads: [],
    heartbeat: inquiries === null ? null : { signature: "fixture", message: {
      ...identity, kind: "availability", issued, expires: issued + exchange.HEARTBEAT_TTL,
      roomChecked: issued, startSeconds: 30, inquiries,
    } },
  };
  // Supply a verified fixture and let the shipped availabilityView age the heartbeat.
  vi.spyOn(exchange, "verifiedExchange").mockResolvedValue(view);
  const client = { read: async () => view, post: vi.fn() };
  const closed = OFF;
  try {
    await act(async () => root.render(createElement(ListingInquiry, { identity, address: "buyer", client })));
    expect(document.body.textContent.includes(closed)).toBe(inquiries === false);
    expect(document.body.textContent.includes("Send public question")).toBe(inquiries === true);
    await act(async () => { await vi.advanceTimersByTimeAsync(148_000); });
    expect(document.body.textContent).toContain("It has not said whether it takes jobs now");
    if (inquiries !== null) expect(document.body.textContent).toContain("Heartbeat 148s ago");
    expect(document.body.textContent).not.toContain(closed);
    expect(document.body.textContent).not.toContain("Send public question");
    expect(client.post).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
