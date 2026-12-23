// What the balance card says when a provider's key was not sent: it goes to another server, or nobody can say where.
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProviderSpendPanel } from "../src/renderer/src/components/ProviderSpendPanel.js";
import { initialProviderBalance, type ProviderBalanceError } from "../src/shared/providerBalance.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ["custom_endpoint", "Not checked · custom endpoint", "points to another server"],
  ["config_unreadable", "Not checked · config.toml unreadable", "config.toml cannot be read"],
] as const)("says %s in its own words", async (errorCode: ProviderBalanceError, label, reason) => {
  const dom = installMiniDom();
  const providerBalance = async (id: string) => ({ ...initialProviderBalance(id), status: "error", checkedAt: 1_766_400_000_000, errorCode, message: "" });
  Object.assign(dom.window, { agenc: { providerBalance } });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(ProviderSpendPanel, { providerId: "deepseek", credentialRevision: "1", onWarningChange: () => {} })); });
  await act(async () => { [...dom.document.querySelectorAll("button")][0]!.dispatchEvent(new MiniEvent("click")); });
  const line = dom.document.querySelector("p.provider-spend-error")!;
  expect(line.textContent).toBe(label);
  expect(line.getAttribute("aria-label")).toContain(reason);
  await act(async () => root.unmount());
});
