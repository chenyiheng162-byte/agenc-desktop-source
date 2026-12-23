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
