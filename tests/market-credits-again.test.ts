/**
 * Seen on 2026-12-23 with one refused request at the start: "Could not check USDC credits. Any credits shown may be
 * out of date." stood on Home for as long as Market was open, though everything else had come back after 15 seconds.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const SENTENCE = "Could not check USDC credits.";
const NETWORK = { ok: false, error: { code: "NETWORK", message: "The network could not be reached. Try again in a moment." } };
const NONE = { ok: true, result: [] };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.resetModules();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The credits on Home, whose first check fails. */
async function credits() {
  const dom = installMiniDom(), wallet = { answer: NETWORK as unknown, asked: 0 };
  dom.window.agenc = { marketCall: async (method: string) => {
    expect(method).toBe("wallet.usdcCredits");
    wallet.asked += 1;
    return wallet.answer;
  } };
  const { UsdcCredits } = await import("../src/renderer/src/components/market/UsdcCredits.js");
  const { createRoot } = await import("react-dom/client");
  const place = dom.document.createElement("div");
  dom.document.body.appendChild(place);
  const root = createRoot(place as unknown as Element);
  const show = (offline: boolean) => act(async () => { root.render(createElement(UsdcCredits, { refresh: () => {},
    overview: { network: "mainnet", offline, main: { address: "fixture" }, agents: [] } as unknown as WalletOverview })); });
  await show(false);
  return {
    wallet, show, text: () => place.textContent ?? "",
    pass: async (ms: number) => { for (let left = ms; left > 0; left -= 1_000) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(1_000, left)); }); },
    press: () => act(async () => { dom.document.querySelectorAll("button")[0]!.dispatchEvent(new MiniEvent("click")); }),
    end: () => act(async () => { root.unmount(); }),
  };
}

it("checks the credits again by itself, and the sentence goes", async () => {
  const home = await credits();
  expect(home.wallet.asked).toBe(1);
  expect(home.text()).toContain(SENTENCE);
  home.wallet.answer = NONE;
  await home.pass(19_000);
  expect(home.wallet.asked).toBe(1);
  await home.pass(2_000);
  expect(home.wallet.asked).toBe(2);
  expect(home.text()).not.toContain(SENTENCE);
  // Nobody asked, so nothing is said about it.
  expect(home.text()).not.toContain("No USDC credits are due.");
  await home.pass(600_000);
  expect(home.wallet.asked).toBe(2);
  await home.end();
});

it("gives up after three more checks, until somebody presses", async () => {
  const home = await credits();
  await home.pass(90_000);
  expect(home.wallet.asked).toBe(3);
  await home.pass(900_000);
  expect(home.wallet.asked).toBe(4);
  expect(home.text()).toContain(SENTENCE);
  home.wallet.answer = NONE;
  await home.press();
  expect(home.wallet.asked).toBe(5);
  expect(home.text()).not.toContain(SENTENCE);
  expect(home.text()).toContain("No USDC credits are due.");
  await home.end();
});

it("asks for nothing while the connection is at its limit, and not after Home is closed", async () => {
  const home = await credits();
  await home.show(true);
  await home.pass(300_000);
  expect(home.wallet.asked).toBe(1);
  await home.show(false);
  await home.pass(21_000);
  expect(home.wallet.asked).toBe(2);
  await home.end();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(home.wallet.asked).toBe(2);
});
