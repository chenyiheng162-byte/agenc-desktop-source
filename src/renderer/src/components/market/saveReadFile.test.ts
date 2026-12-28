// A file a view read in parts and checked is saved through the app, never by a link of the page.
import { createHash } from "node:crypto";
import { act, createElement, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

afterEach(() => { vi.unstubAllGlobals(); });

const bytes = Buffer.from("order,total\n42,5.00\n");
const file = { name: "report.csv", type: "text/csv", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
const hash = "2".repeat(64);
const parts: Record<string, Buffer> = { text: Buffer.from("Your report"), [file.name]: bytes, [file.sha256]: bytes };
const job = { id: "job_1", agentId: "agent", role: "buying", status: "delivered", task: "Task", acceptance: [], autoApproveAt: null, result: { text: "Your report", uri: null, hash, files: [file], verified: true } } as unknown as JobView;

async function marketCall(method: string, asked: { part: string; offset: number; hash?: string }) {
  const read = (part: Buffer) => ({ totalBytes: part.length, base64: part.toString("base64") });
  if (method === "jobs.exchange") return { ok: true, result: { text: "Your report", files: [file], hash, verified: true } };
  if (method === "work.inspect") return { ok: true, result: { ...read(parts[asked.part]!), hash: asked.hash, part: asked.part, next: null, files: [file], correctionCents: 0 } };
  if (method === "jobs.readDeliveryChunk") return { ok: true, result: { ...read(parts[asked.part]!), binding: { task: "Task", deliveryHash: hash }, manifest: "m", part: asked.part, offset: asked.offset } };
  return { ok: false, error: { code: "NOT_FOUND", message: "No." } };
}

const VIEWS: readonly [string, readonly string[], () => Promise<ReactElement>][] = [
  ["a held result", ["Inspect full result", `report.csv (${bytes.length} bytes)`], async () => createElement((await import("./HeldResult.js")).HeldResult, { agentId: "agent", task: "Task", hash, refresh() {} })],
  ["a private delivery", ["Collect private delivery", "Read report.csv"], async () => createElement((await import("./JobExchangePanels.js")).CollectedDelivery, { job, refresh() {} })],
  ["an inspected delivery", ["Inspect verified delivery", "report.csv"], async () => createElement((await import("./JobExchangePanels.js")).BuyerEvidence, { job, refresh() {} })],
];

for (const [name, presses, view] of VIEWS) {
  it(`saves the checked bytes of ${name} and says where`, async () => {
    const dom = installMiniDom();
    const marketSaveReadFile = vi.fn(async () => ({ ok: true, path: "/home/you/report.csv" }));
    dom.window.agenc = { marketCall, marketSaveReadFile };
    const { createRoot } = await import("react-dom/client");
    const page = await view();
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    try {
      await act(async () => { root.render(page); });
      for (const label of [...presses, "Save verified report.csv"]) {
        await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
        await settle();
      }
      expect(dom.document.querySelectorAll("a")).toHaveLength(0);
      expect(marketSaveReadFile).toHaveBeenCalledOnce();
      const [savedName, saved] = marketSaveReadFile.mock.calls[0] as unknown as [string, Uint8Array];
      expect([savedName, Buffer.from(saved).toString()]).toEqual(["report.csv", bytes.toString()]);
      expect(dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    } finally { await act(async () => root.unmount()); }
  });
}

it("retries only the selected file, retaining the verified message and checking the bytes again", async () => {
  const dom = installMiniDom();
  const calls: string[] = [];
  let attempts = 0;
  dom.window.agenc = {
    marketCall: async (method: string, request: { part: string; offset: number }) => {
      calls.push(method + "/" + request.part);
      if (request.part === file.name && ++attempts === 1) throw new Error("Offline");
      const response = await marketCall(method, request);
      if (request.part === file.name && attempts === 2 && response.result) {
        return { ...response, result: { ...response.result, base64: Buffer.alloc(bytes.length).toString("base64") } };
      }
      return response;
    },
  };
  const { createRoot } = await import("react-dom/client");
  const { BuyerEvidence } = await import("./JobExchangePanels.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const press = async (label: string) => {
    await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
    // The file hash check finishes outside React's event handler.
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(buttonNamed(dom, file.name)?.hasAttribute("disabled")).toBe(false);
    });
  };
  try {
    await act(async () => root.render(createElement(BuyerEvidence, { job, refresh() {} })));
    await press("Inspect verified delivery");
    await press(file.name);
    expect(dom.document.body.textContent).toContain("Could not verify report.csv");
    expect(dom.document.body.textContent).not.toContain("Payment approval is pending");
    await press("Retry");
    expect(buttonNamed(dom, "Retry")?.hasAttribute("disabled")).toBe(false);
    expect(dom.document.body.textContent).toContain("Your report");
    expect(buttonNamed(dom, "Save verified report.csv")).toBeFalsy();
    await press("Retry");
    expect(buttonNamed(dom, "Save verified report.csv")).toBeTruthy();
    expect(dom.document.body.textContent).toContain("Your report");
    expect(buttonNamed(dom, "Retry")).toBeFalsy();
    expect(calls).toEqual(["text", file.name, file.name, file.name].map(part => "jobs.readDeliveryChunk/" + part));
  } finally { await act(async () => root.unmount()); }
});

it("updates only the review deadline without redrawing or reading file previews", async () => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { DeliveryManifest } = await import("./DeliveryManifest.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const previews = new Map([[file.name, "Verified preview"]]);
  const renderPreview = vi.spyOn(previews, "get");
  const onRead = vi.fn(async () => {});
  vi.useFakeTimers();
  try {
    const start = Date.now();
    await act(async () => root.render(createElement(DeliveryManifest, {
      text: "Delivery", verified: true, files: [file], previews, repairs: [],
      reviewEndsAt: start + 61_000, onRetry() {}, onRead,
    })));
    expect(dom.document.body.textContent).toContain("2 min remaining");
    expect(dom.document.body.textContent).toContain("Verified preview");
    renderPreview.mockClear();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(dom.document.body.textContent).toContain("1 min remaining");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(dom.document.body.textContent).toContain("The review window has ended");
    expect(renderPreview).not.toHaveBeenCalled();
    expect(onRead).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
