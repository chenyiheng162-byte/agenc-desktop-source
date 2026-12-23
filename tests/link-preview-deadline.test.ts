import { expect, it, vi } from "vitest";

const workers = vi.hoisted(() => [] as { asked: number; ended: boolean }[]);
// A parser that never finishes its page.
vi.mock("node:worker_threads", async () => {
  const { EventEmitter } = await import("node:events");
  class Worker extends EventEmitter {
    asked = 0;
    ended = false;
    constructor() { super(); workers.push(this); }
    unref(): void { /* nothing to hold open */ }
    postMessage(): void { this.asked += 1; }
    async terminate(): Promise<number> { this.ended = true; return 1; }
  }
  return { Worker, default: { Worker } };
});
const { parseMetadata } = await import("../src/main/linkPreviewParser.js");

it("stops a parser that does not finish a page, and reads the next page with a new one", async () => {
  const started = performance.now();
  const both = Promise.all([parseMetadata("<title>One</title>"), parseMetadata("<title>Two</title>")]);
  expect(await both).toEqual([null, null]);
  // 250 ms for each page.
  expect(performance.now() - started).toBeGreaterThan(480);
  expect(workers.map(({ asked, ended }) => ({ asked, ended }))).toEqual([{ asked: 1, ended: true }, { asked: 1, ended: true }]);
});
