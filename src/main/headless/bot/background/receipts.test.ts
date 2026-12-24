import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { BotContext } from "../contract.js";
import { shortId } from "../ids.js";
import { openEvents } from "../store/events.js";
import { openNotices } from "../store/notices.js";
import { watchReceipts } from "./receipts.js";
import { firstLine } from "../testing/words.js";

it.each(["error", "incomplete"])("waits for the earned task after a lookup %s, even across a restart", async state => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-"));
  const row = { agentId: "a", jobId: "earn_a_T", kind: "earned", amount: { lamports: "5000" }, signature: "5".repeat(88) };
  let available = false;
  function open() {
    const events = openEvents(join(dir, "events"));
    const notices = openNotices(join(dir, "notices"), events.all());
    const watcher = watchReceipts(events.all());
    const ctx = {
      agentId: "a", events, notices,
      reader: { call: async () => ({ activity: [row] }) },
      wallet: { call: async () => {
        if (!available && state === "error") throw Error("Details unavailable");
        return { job: { title: "A haiku", task: available ? "T" : null } };
      } },
      finality: async () => ({ state: "finalized", slot: 9, at: Date.now() }),
    } as unknown as BotContext;
    return { events, notices, watcher, look: () => watcher.look(ctx), close() { notices.close(); events.close(); } };
  }
  let pass = open();
  try {
    await pass.look();
    // Nothing about the payment is written down.
    expect([...pass.events.last("paid"), ...pass.events.last("spent")]).toEqual([]);
    expect(pass.notices.pending()).toHaveLength(0);
    expect(pass.watcher.open).toBe(true);
    for (let i = 0; i < 5; i++) await pass.look();
    expect(pass.watcher.open).toBe(false);
    pass.close();
    available = true;
    pass = open();
    await pass.look();
    await pass.look();
    expect(pass.events.last("paid")).toMatchObject([{ job: shortId("job", "T"), task: "T", title: "A haiku" }]);
    const notices = pass.notices.pending();
    expect(notices).toMatchObject([{ kind: "paid", text: expect.stringContaining("A haiku") }]);
    pass.notices.shown(notices.map(n => n.id));
    pass.close();
    pass = open();
    await pass.look();
    expect(pass.events.last("paid")).toHaveLength(1);
    expect(pass.notices.pending()).toHaveLength(0);
  } finally {
    pass.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps the task of a payment the bot made", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-"));
  const events = openEvents(join(dir, "events")), notices = openNotices(join(dir, "notices"), []);
  try {
    const row = { agentId: "a", jobId: "job_1", kind: "paid", amount: { lamports: "5000" }, signature: "3".repeat(88) };
    await watchReceipts([]).look({
      agentId: "a", events, notices, reader: { call: async () => ({ activity: [row] }) },
      wallet: { call: async () => ({ job: { title: "A haiku", task: "T" } }) }, finality: async () => ({ state: "finalized", slot: 9, at: Date.now() }),
    } as unknown as BotContext);
    expect(events.last("spent")).toMatchObject([{ task: "T", title: "A haiku", signature: row.signature, slot: 9 }]);
  } finally {
    notices.close(); events.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([["with its reason", "Nobody decided about the delivery in time.", ['Payment sent: 0.000005 SOL for "A haiku". It is final. Nobody decided about the delivery in time.']],
  ["as always", undefined, ['Payment sent: 0.000005 SOL for "A haiku". It is final.']], ["without its reason after somebody heard that", null, ['Payment sent: 0.000005 SOL for "A haiku". It is final.']]] as const)("tells a payment that went out %s", async (_how, why, told) => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-"));
  const events = openEvents(join(dir, "events")), notices = openNotices(join(dir, "notices"), []);
  try {
    const row = { agentId: "a", jobId: "job_1", kind: "paid", amount: { lamports: "5000" }, signature: "3".repeat(88) };
    await watchReceipts([], (_ctx, job) => job === "job_1" ? why : undefined).look({
      agentId: "a", events, notices, reader: { call: async () => ({ activity: [row] }) },
      wallet: { call: async () => ({ job: { title: "A haiku", task: "T" } }) }, finality: async () => ({ state: "finalized", slot: 9, at: Date.now() }),
    } as unknown as BotContext);
    expect(notices.pending().map(({ text }) => firstLine(text))).toEqual(told);
    // The history has it in any case.
    expect(events.last("spent")).toHaveLength(1);
  } finally {
    notices.close(); events.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("names a payment that was written down before its job could be read, without telling it again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-"));
  const signature = "4".repeat(88), jobId = "earn_a_T";
  const row = { agentId: "a", jobId, kind: "earned", amount: { lamports: "5000" }, signature };
  const events = openEvents(join(dir, "events"));
  events.add("paid:" + signature, { type: "paid", signature, slot: 9, paidAt: 1, job: shortId("order", jobId), task: "", from: "open", title: "", amount: { asset: "SOL", units: "5000" }, fee: null });
  const notices = openNotices(join(dir, "notices"), events.all());
  notices.shown(notices.pending().map(notice => notice.id));
  const jobs = vi.fn(async () => ({ job: { title: "A haiku", task: "T" } }));
  const ctx = { agentId: "a", events, notices, reader: { call: async () => ({ activity: [row] }) }, wallet: { call: jobs } } as unknown as BotContext;
  const watcher = watchReceipts(events.all());
  await watcher.look(ctx);
  await watcher.look(ctx);
  expect(jobs).toHaveBeenCalledTimes(1);
  events.close();
  const again = openEvents(join(dir, "events"));
  expect(again.last("paid")).toMatchObject([{ seq: 1, job: shortId("job", "T"), task: "T", title: "A haiku" }]);
  expect(notices.pending()).toHaveLength(0);
  again.close();
  notices.close();
  rmSync(dir, { recursive: true, force: true });
});

it("reads no job again for a payment it knows", async () => {
  const task = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN", jobId = `earn_agent_1_${task}`;
  const jobs = vi.fn();
  const watcher = watchReceipts([{ seq: 1, at: 1, key: "paid:x", type: "paid", signature: "x", slot: 1, paidAt: 1, job: shortId("job", task), task, from: "open", title: "A haiku",
    amount: { asset: "SOL", units: "1" }, fee: null }]);
  await watcher.look({ agentId: "agent_1", reader: { call: async () => ({ activity: [{ agentId: "agent_1", jobId, kind: "earned", amount: { lamports: "1" } }] }) }, wallet: { call: jobs } } as unknown as BotContext);
  expect(jobs).not.toHaveBeenCalled();
  expect(watcher.open).toBe(false);
});

it("tells nothing again on a new computer, and once what became final after its notes began", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-")), begun = 1_800_000_000_000, jobs = vi.fn();
  let now = begun, last: object = { state: "pending" };
  const row = (n: number, ts: number) => ({ agentId: "a", jobId: `earn_a_T${n}`, kind: "earned", amount: { lamports: "5000" }, signature: String(n).repeat(88), ts });
  // Two of last week, one that was final a few minutes ago, one of a moment ago that is not final yet, and one that came
  // in between the two computers: the wallet service finds it only now, but it was final long before.
  const activity = [row(6, begun + 1_000), row(4, begun - 2_000), row(3, begun - 300_000), row(2, begun - 6 * 86_400_000), row(1, begun - 7 * 86_400_000)];
  const open = () => {
    const events = openEvents(join(dir, "events"), () => now), notices = openNotices(join(dir, "notices"), events.all(), () => now), watcher = watchReceipts(events.all());
    const ctx = { agentId: "a", events, notices, reader: { call: async () => ({ activity }) },
      wallet: { call: async (_: string, { jobId }: { jobId: string }) => { jobs(jobId); return { job: { title: `Job ${jobId.at(-1)}`, task: jobId } }; } },
      finality: async (signature: string) => signature.startsWith("4") ? last : { state: "finalized", slot: 9, at: signature.startsWith("5") ? now : begun - 301_000 } } as unknown as BotContext;
    return { look: () => watcher.look(ctx), told: () => notices.pending(50).map(notice => notice.text), close() { notices.close(); events.close(); } };
  };
  let bot = open();
  await bot.look();
  expect(bot.told()).toEqual([]);
  // What is a week old is not even read.
  expect(jobs.mock.calls.flat()).toEqual(["earn_a_T3", "earn_a_T4", "earn_a_T6"]);
  bot.close();
  // It becomes final while nothing runs, and another one comes in. The new start still knows when its notes began.
  now += 3_600_000;
  last = { state: "finalized", slot: 10, at: begun - 2_000 };
  activity.unshift(row(5, now));
  bot = open();
  await bot.look();
  await bot.look();
  expect(bot.told().map(firstLine)).toEqual(['Payment received: 0.000005 SOL for "Job 4". It is final.', 'Payment received: 0.000005 SOL for "Job 5". It is final.']);
  bot.close();
  rmSync(dir, { recursive: true, force: true });
});

it("does not ask for ever for a payment nobody can name, and tells it once when somebody can", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-receipt-"));
  let now = 1_800_000_000_000, looks = 0;
  const events = openEvents(join(dir, "events"), () => now), notices = openNotices(join(dir, "notices"), [], () => now);
  try {
    const row = { agentId: "a", jobId: "job_1", kind: "paid", amount: { lamports: "5000" }, ts: now, signature: null as string | null };
    const watcher = watchReceipts([]);
    const look = () => watcher.look({
      agentId: "a", events, notices, now: () => now, reader: { call: async (method: string) => method === "activity.list" ? { activity: [row] } : { rows: [] } },
      wallet: { call: async () => { looks += 1; return { job: { title: "A haiku", task: "T" } }; } }, finality: async () => ({ state: "finalized", slot: 9, at: now }),
    } as unknown as BotContext);
    await look();
    expect(watcher.open).toBe(true);
    // A computer that stays awake for a day.
    for (let passed = 0; passed < 86_400_000; passed += 15_000) {
      now += 15_000;
      await look();
      expect(watcher.open).toBe(passed + 15_000 < 600_000);
    }
    expect(looks).toBeLessThan(16);
    expect(notices.pending()).toHaveLength(0);
    row.signature = "3".repeat(88);
    await look();
    await look();
    expect(events.last("spent")).toMatchObject([{ title: "A haiku", signature: row.signature }]);
    expect(notices.pending()).toHaveLength(1);
  } finally {
    notices.close(); events.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
