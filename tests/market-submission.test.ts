import { afterEach, expect, it, vi } from "vitest";
import { marketCall } from "../src/renderer/src/market.js";
import { waitingRows } from "../src/renderer/src/components/market/WaitingForYou.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";

afterEach(() => vi.unstubAllGlobals());

it("lets go only for the matching acknowledgement, then shows a later failure in Notifications", async () => {
  const job = { id: "sending", title: "Short report", role: "buying", status: "starting" } as JobView;
  const listeners = new Set<(e: unknown) => void>();
  const send = (id: string) => listeners.forEach(fn => fn({ type: "job", jobId: job.id, submitted: { job, id, action: "hire" } }));
  let answer!: (result: unknown) => void;
  vi.stubGlobal("window", { agenc: {
    onMarketEvent: (fn: (e: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    marketCall: () => new Promise(resolve => { answer = resolve; }),
  } });
  let released = false;
  const request = marketCall("approvals.decide", { approvalId: "ours", approve: true }).then(result => {
    released = true;
    return result.job;
  });
  send("theirs");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(released).toBe(false);
  send("ours");
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(released).toBe(true);
  expect(await request).toEqual(job);
  answer({ ok: false, error: { code: "NETWORK", message: "The confirmation could not be checked." } });
  const onLook = vi.fn();
  const notices = () => waitingRows({ data: { buying: [job], working: [], approvals: [], inbox: [] },
    names: new Map(), now: Date.now(), onLook } as unknown as Parameters<typeof waitingRows>[0]);
  await expect.poll(() => notices().length).toBe(1);
  const notice = notices()[0]!;
  expect(notice.note).toMatch(/confirm/i);
  if ("run" in notice.action) notice.action.run();
  expect(onLook).toHaveBeenCalledWith(job);
  expect(listeners.size).toBe(0);
  const { forgetSubmission } = await import("../src/renderer/src/marketSubmissions.js");
  forgetSubmission(job.id);
});

it("keeps waiting for the ordinary answer from an older wallet", async () => {
  const job = { id: "older", status: "paid" };
  vi.stubGlobal("window", { agenc: { marketCall: async () => ({ ok: true, result: { job } }) } });
  expect(await marketCall("jobs.approve", { jobId: job.id, quoteId: "old" })).toEqual({ job });
});

it("reports an accepted transfer immediately and keeps an eventual failure visible", async () => {
  const receive = new Set<(event: unknown) => void>();
  vi.stubGlobal("window", { agenc: { onMarketEvent: (f: (e: unknown) => void) => {
    receive.add(f);
    return () => receive.delete(f);
  } } });
  const { followOperation, operations, dismissOperation } = await import("../src/renderer/src/marketSubmissions.js");
  const answer = Promise.withResolvers<void>();
  const onSent = vi.fn();
  const request = followOperation("wallet.confirmTransfer", "move", "Transfer", () => answer.promise, onSent);
  const event = (id: string) => receive.forEach(fn => fn({ type: "activity", submitted: { method: "wallet.confirmTransfer", id, signature: "wire" } }));
  event("other");
  expect(onSent).not.toHaveBeenCalled();
  event("move");
  expect(onSent).toHaveBeenCalledWith("wire");
  await request;
  answer.reject(new Error("Transfer failed."));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(operations()).toEqual([expect.objectContaining({ title: "Transfer", failure: "Transfer failed." })]);
  dismissOperation(operations()[0]!.key);
  expect(receive.size).toBe(0);
});

it("keeps a second payment independent and follows an uncertain first answer even off the visible list", async () => {
  const { submission, forgetSubmission, untilSubmitted } = await import("../src/renderer/src/marketSubmissions.js");
  const receive = new Set<(event: unknown) => void>();
  vi.stubGlobal("window", { agenc: { onMarketEvent: (f: (e: unknown) => void) => {
    receive.add(f);
    return () => receive.delete(f);
  } } });
  const start = (id: string) => {
    const job = { id, title: id, role: "buying", status: "delivered" } as JobView;
    const result = Promise.withResolvers<{ job: JobView }>();
    const show = vi.fn();
    const early = untilSubmitted("jobs.approve", { jobId: id, quoteId: id },
      () => result.promise, show);
    receive.forEach(fn => fn({ type: "job", jobId: id, submitted: { job, id, action: "approve" } }));
    return { job, result, show, early };
  };
  const a = start("first-pay");
  const b = start("second-pay");
  expect((await a.early).job.status).toBe("delivered");
  expect((await b.early).job.status).toBe("delivered");
  const paid = { ...b.job, status: "paid" as const };
  b.result.resolve({ job: paid });
  await b.result.promise;
  expect(b.show.mock.calls.flat().map(j => j.status)).toEqual(["delivered", "paid"]);
  expect(submission(b.job)).toBeUndefined();
  expect(submission(a.job)).toBeDefined();
  a.result.resolve({ job: a.job });
  await a.result.promise;
  expect(submission(a.job)?.failure).toMatch(/confirm/i);
  const notices = waitingRows({ data: { buying: [], working: [], approvals: [], inbox: [] },
    names: new Map(), now: Date.now() } as unknown as Parameters<typeof waitingRows>[0]);
  expect(notices.find(row => row.key === "check:first-pay")?.note).toMatch(/confirm/i);
  forgetSubmission(a.job.id);
  expect(receive.size).toBe(0);
});

it("matches a batch of failed confirmations in one pass and keeps the latest job state", async () => {
  const { failedSubmissions, forgetSubmission, untilSubmitted } = await import("../src/renderer/src/marketSubmissions.js");
  let receive!: (event: unknown) => void;
  vi.stubGlobal("window", { agenc: { onMarketEvent: (fn: typeof receive) => { receive = fn; return () => {}; } } });
  const jobs = Array.from({ length: 32 }, (_, i) => ({ id: "batch-" + i, status: "delivered" } as JobView));
  try {
    for (const job of jobs) {
      const result = Promise.withResolvers<{ job: JobView }>();
      const early = untilSubmitted("jobs.approve", { jobId: job.id, quoteId: job.id }, () => result.promise, vi.fn());
      receive({ type: "job", jobId: job.id, submitted: { job, id: job.id, action: "approve" } });
      await early;
      result.resolve({ job });
      await result.promise;
    }
    let reads = 0;
    const other = Array.from({ length: 1000 }, (_, i) => ({ get id() { reads++; return "ordinary-" + i; } } as JobView));
    const paid = { ...jobs[0]!, status: "paid" as const };
    const updated = { ...jobs[1]!, title: "Updated" };
    const asWorker = { ...jobs[2]!, title: "Working" };
    const failures = failedSubmissions([...other, paid, updated], [jobs[0]!, jobs[1]!, asWorker])
      .map(row => row.job).filter(job => job.id.startsWith("batch-"));
    expect(failures).toEqual([updated, asWorker, ...jobs.slice(3)]);
    expect(reads).toBeLessThanOrEqual(other.length);
  } finally {
    for (const job of jobs) forgetSubmission(job.id);
  }
});

it.each([true, false])("ends unacknowledged waits after two minutes with a listener present (%s)", async listening => {
  vi.useFakeTimers();
  const off = vi.fn();
  const stop = vi.fn();
  let give!: (value: { job: JobView }) => void;
  const answer = new Promise<{ job: JobView }>(resolve => { give = resolve; });
  try {
    vi.stubGlobal("window", { agenc: listening ? { onMarketEvent: vi.fn().mockReturnValueOnce(off).mockReturnValueOnce(stop) } : {} });
    const { followOperation, untilSubmitted } = await import("../src/renderer/src/marketSubmissions.js");
    const show = vi.fn(), failed = vi.fn();
    const job = { id: "timed", status: "paid" } as JobView;
    const jobCall = untilSubmitted("jobs.approve", { jobId: job.id, quoteId: "timed-quote" }, () => answer, show).catch(failed);
    const transfer = followOperation("wallet.confirmTransfer", "timed-op", "Transfer", () => answer).catch(failed);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledTimes(2);
    expect(off).toHaveBeenCalledTimes(Number(listening));
    expect(stop).toHaveBeenCalledTimes(Number(listening));
    expect(show).not.toHaveBeenCalled();
    give({ job });
    await Promise.all([jobCall, transfer]);
    expect(show).toHaveBeenCalledWith(job);
    expect(off).toHaveBeenCalledTimes(Number(listening));
  } finally { vi.useRealTimers(); }
});

it("marks an acknowledged job unknown if confirmation stalls, then accepts its late receipt", async () => {
  const { submission, untilSubmitted, forgetSubmission } = await import("../src/renderer/src/marketSubmissions.js");
  const answer = Promise.withResolvers<{ job: JobView }>();
  const job = { id: "slow", status: "delivered" } as JobView;
  const show = vi.fn(), stop = vi.fn();
  let send!: (value: unknown) => void;
  vi.stubGlobal("window", { agenc: { onMarketEvent(fn: typeof send) { send = fn; return stop; } } });
  vi.useFakeTimers();
  try {
    const call = untilSubmitted("jobs.approve", { jobId: job.id, quoteId: "one" }, () => answer.promise, show);
    send({ type: "job", jobId: job.id, submitted: { job, id: "one", action: "approve" } });
    expect((await call).job).toBe(job);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stop).toHaveBeenCalledOnce();
    expect(submission(job)?.failure).toMatch(/confirm/i);
    const paid = { ...job, status: "paid" as const };
    answer.resolve({ job: paid });
    await vi.advanceTimersByTimeAsync(0);
    expect(show).toHaveBeenLastCalledWith(paid);
    expect(submission(job)).toBeUndefined();
  } finally { forgetSubmission(job.id); vi.useRealTimers(); }
});
