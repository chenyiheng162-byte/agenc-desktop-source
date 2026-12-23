// "Look at it" in Notifications opens a job on the Jobs tab. The pressed button is hidden with its tab, so the keyboard
// was left nowhere: the next Tab went past Market. Until 0.1.38 the list stood above the tabs and kept the focus.
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const delivered = (id: string, title: string) => ({
  id, agentId: "agent_1", role: "buying", kind: "hire", title, request: title, status: "delivered", statusText: "Delivered.", price: usd(20),
  canApprove: false, canRefund: false, canAskChanges: false, canRate: false, canDispute: false, autoApproveAt: null, terms: null, turnDown: null,
  task: null, result: null, rating: null, receiptUrl: null, createdAt: 1, updatedAt: 1,
}) as unknown as JobView;

afterEach(() => { vi.unstubAllGlobals(); });

it("moves the focus to the job another tab asked for, and leaves it alone when nobody asks", async () => {
  const dom = installMiniDom();
  dom.window.agenc = { timeline: true, marketCall: async () => ({ ok: false, error: { code: "NETWORK", message: "Not now." } }) };
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const overview = { network: "mainnet", agents: [{ id: "agent_1", name: "My assistant", address: "", balance: usd(0) }],
    main: { address: "", balance: usd(0), balanceKnown: true } } as unknown as WalletOverview;
  const data = { overview, approvals: [], buying: [delivered("job_1", "A haiku"), delivered("job_2", "Logo ideas")], working: [], activity: [] };
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const seen = vi.fn();
  const draw = (focusJobId: string | null) => act(async () => root.render(createElement(MarketJobs, {
    data, role: "buying" as const, onRole() {}, focusJobId, onFocused: seen, onFindSomeone() {}, refresh() {},
  })));
  try {
    await draw(null);
    expect(dom.document.activeElement).toBe(dom.document.body);
    await draw("job_2");
    expect(dom.document.activeElement.textContent).toContain("Logo ideas");
    expect(dom.document.activeElement.getAttribute("aria-expanded")).toBe("true");
    expect(seen).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});
