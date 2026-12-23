// A picture that came with a delivery, or that a job room made, is drawn only when its size is one the window can take.
import { createHash } from "node:crypto";
import { act, createElement, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { JobResult, JobView } from "../../../../vendor/agenc-wallet/types.js";

afterEach(() => { vi.unstubAllGlobals(); });

const png = (side: number): Buffer => {
  const bytes = Buffer.alloc(64);
  Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1").copy(bytes);
  bytes.writeUInt32BE(side, 16);
  bytes.writeUInt32BE(side, 20);
  return bytes;
};
const listed = (bytes: Buffer) => ({ name: "chart.png", type: "image/png", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });

async function drawn(agenc: Record<string, unknown>, element: () => Promise<ReactElement>, open?: readonly string[]) {
  const dom = installMiniDom();
  dom.window.agenc = agenc;
  const { createRoot } = await import("react-dom/client");
  const page = await element();
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    await act(async () => { root.render(page); });
    await settle();
    for (const label of open ?? []) {
      await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
      await settle();
    }
    return { pictures: dom.document.querySelectorAll("img").length, text: dom.document.body.textContent, save: buttonNamed(dom, "Save") };
  } finally {
    await act(async () => root.unmount());
  }
}

for (const [side, pictures] of [[96, 1], [23_000, 0]] as const) {
  it(`a delivered picture of ${side} by ${side} points is ${pictures ? "shown" : "offered to save"}`, async () => {
    const bytes = png(side), file = listed(bytes);
    const job = { id: "job_1", role: "buying", status: "delivered", acceptance: [] } as unknown as JobView;
    const result = { text: "Your chart", uri: null, hash: "2".repeat(64), files: [file], verified: true } as unknown as JobResult;
    const seen = await drawn({ marketCall: async () => ({ ok: true, result: { file: { ...file, base64: bytes.toString("base64") } } }) }, async () => {
      const { JobDelivery } = await import("./MarketJobs.js");
      return createElement(JobDelivery, { job, result, whole: "idle", onWhole: () => {} });
    });
    expect(seen.pictures).toBe(pictures);
    expect(seen.text.includes("This picture is too large to show here. You can save it.")).toBe(!pictures);
    expect(seen.save).toBeDefined();
  });

  it(`a held picture of ${side} by ${side} points is ${pictures ? "shown" : "offered to save"}`, async () => {
    const bytes = png(side), file = listed(bytes);
    const parts: Record<string, Buffer> = { text: Buffer.from("Your chart"), [file.sha256]: bytes };
    const seen = await drawn({ marketCall: async (_method: string, asked: { part: string; hash: string }) => ({ ok: true, result: {
      hash: asked.hash, part: asked.part, totalBytes: parts[asked.part]!.length, base64: parts[asked.part]!.toString("base64"), next: null, files: [file], correctionCents: 0,
    } }) }, async () => {
      const { HeldResult } = await import("./HeldResult.js");
      return createElement(HeldResult, { agentId: "agent", task: "task", hash: "2".repeat(64), refresh: () => {} });
    }, ["Inspect full result", `chart.png (${bytes.length} bytes)`]);
    expect(seen.pictures).toBe(pictures);
    expect(seen.text.includes("This picture is too large to show here. You can save it.")).toBe(!pictures);
    expect(seen.text).toContain("Save verified chart.png");
  });
}
