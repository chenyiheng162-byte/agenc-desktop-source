import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { AskBook, EventStore } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { collectStatus } from "./status.js";

it("says of the last payments what they were for and where the network has them", async () => {
  const rows = {
    paid: [{ type: "paid", at: 5, paidAt: 10, signature: "SigIn", slot: 7, job: "job-1", task: "TaskIn", from: "open", title: "Retry copy", amount: { asset: "USDC", units: "950000" }, fee: null }],
    step: [{ type: "step", at: 15, key: "step:send:q-2:end", op: "q-2", what: "Send 0.50 USDC out to 9VNvU…TaZWP", state: "done", ref: "SigSend" },
      { type: "step", at: 14, key: "step:send:q-2", op: "q-2", what: "Send 0.50 USDC out to 9VNvU…TaZWP", state: "begun" },
      { type: "step", at: 13, key: "step:send:q-1:end", op: "q-1", what: "Send 9.00 USDC out to 9VNvU…TaZWP", state: "failed", ref: "SigNone" }],
    spent: [{ type: "spent", at: 5, paidAt: 20, signature: "SigOut", slot: 9, order: "order-1", task: "TaskOut", title: "Haiku", amount: { asset: "USDC", units: "2000000" } }],
  };
  const paths = botPaths(mkdtempSync(join(tmpdir(), "bot-status-")));
  try {
    prepareFolders(paths);
    const { paid } = await collectStatus({ version: "1", paths, network: "sandbox", setup: false, ready: false, ctx: null, modules: [],
      asks: { list: () => [] } as unknown as AskBook, events: { last: (type: "paid" | "spent" | "step") => rows[type] } as unknown as EventStore });
    expect(paid).toEqual([
      { way: "sent", title: "Haiku", amount: "2.00 USDC", at: 20, task: "TaskOut", signature: "SigOut", slot: 9 },
      { way: "sent", title: "money out to 9VNvU…TaZWP", amount: "0.50 USDC", at: 15, signature: "SigSend" },
      { way: "received", title: "Retry copy", amount: "0.95 USDC", at: 10, task: "TaskIn", signature: "SigIn", slot: 7 },
    ]);
  } finally { rmSync(paths.home, { recursive: true, force: true }); }
});

it.each(["with the buyer", "paid, the network still confirms it"])("reconciles a receipt that arrives while status is reading a job marked %s", async state => {
  const paths = botPaths(mkdtempSync(join(tmpdir(), "bot-receipt-")));
  try {
    prepareFolders(paths);
    const paid = { type: "paid", at: 5, paidAt: 10, signature: "SigIn", slot: 7, job: "job-1", task: "TaskIn", from: "open", title: "Haiku", amount: { asset: "USDC", units: "950000" }, fee: null };
    let finalized = false;
    const input = {
      version: "1", paths, network: "sandbox" as const, setup: false, ready: true,
      ctx: { now: () => 100, reader: { call: async () => null }, limits: async () => null } as unknown as import("../contract.js").BotContext,
      asks: { list: () => [] } as unknown as AskBook,
      events: { last: (type: string) => type === "paid" && finalized ? [paid] : [] } as unknown as EventStore,
      modules: [
        { name: "work", tools: [], async status() {
          const row = { title: "Haiku", state, deliverBy: null, pay: "0.95 USDC" };
          return { jobs: [{ ...row, job: "job-1", task: "TaskIn" }, { ...row, job: "job-2", task: "Other" }] };
        } },
        { name: "slow", tools: [], async status() { await Promise.resolve(); finalized = true; return {}; } },
      ],
    };
    const before = await collectStatus({ ...input, modules: input.modules.slice(0, 1) });
    expect(before.paid).toEqual([]);
    expect(before.jobs.map(row => row.task)).toEqual(["TaskIn", "Other"]);
    const after = await collectStatus(input);
    expect(after.paid).toMatchObject([{ way: "received", task: "TaskIn", amount: "0.95 USDC", signature: "SigIn" }]);
    expect(after.jobs.map(row => row.task)).toEqual(["Other"]);
  } finally { rmSync(paths.home, { recursive: true, force: true }); }
});

it("has no job from before a step that ended while the balance was read", async () => {
  const paths = botPaths(mkdtempSync(join(tmpdir(), "bot-ended-")));
  try {
    prepareFolders(paths);
    const ask = { id: "ask-1", kind: "dispute", title: "Dispute the turn-down", until: 0 };
    let ended = false, on = false, reads = 0;
    const input = {
      version: "1", paths, network: "sandbox" as const, setup: false, ready: true, events: { last: () => [] } as unknown as EventStore,
      asks: { list: (state: string) => state === "approved" && !ended ? [ask] : [] } as unknown as AskBook,
      ctx: {
        now: () => 100, limits: async () => ({ state: ended ? "on" : "off" }),
        // The yes goes through while the wallet reads the balance.
        reader: { call: async () => { await new Promise(resolve => { setTimeout(resolve, 5); }); ended = on; return null; } },
      } as unknown as import("../contract.js").BotContext,
      modules: [{ name: "work", tools: [], async status() { reads++; return { jobs: [{ job: "job-1", task: "Task", title: "Haiku", state: ended ? "disputed" : "turned down", deliverBy: null, pay: "" }] }; } }],
    };
    const before = await collectStatus(input);
    expect([before.pending?.length, before.jobs[0]?.state, before.limits?.state, reads]).toEqual([1, "turned down", "off", 1]);
    on = true;
    const after = await collectStatus({ ...input, ctx: { ...input.ctx } });
    expect([after.pending, after.jobs.map(row => row.state), after.limits?.state, reads]).toEqual([undefined, ["disputed"], "on", 3]);
  } finally { rmSync(paths.home, { recursive: true, force: true }); }
});
