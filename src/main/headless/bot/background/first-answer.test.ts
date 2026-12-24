/** After a start and after a sleep somebody waits for an answer. What nobody waits for begins behind it. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskBook, BotContext, EventStore, ToolCall } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { status } from "../status/module.js";
import { decideInChat, WITH_BUYER } from "../words.js";
import { FirstAnswer } from "./first-answer.js";
import { collectStatus } from "./status.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); decideInChat(false); });

describe("what the background part does by itself", () => {
  let life: AbortController, first: FirstAnswer, on: boolean;
  beforeEach(() => {
    [life, on] = [new AbortController(), false];
    first = new FirstAnswer(life.signal);
    first.begin();
    void first.over().then(() => { on = true; });
  });
  const after = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return on; };

  it("goes on after ten seconds when nobody comes", async () => {
    expect([await after(9_900), await after(200)]).toEqual([false, true]);
  });
  it("waits for the answer of a call, also for one that takes longer than ten seconds", async () => {
    const one = first.came(false), two = first.came(false);
    expect(await after(20_000)).toBe(false);
    one();
    expect(await after(0)).toBe(false);
    two();
    expect(await after(0)).toBe(true);
  });
  it("is held back by no bot that waits for work, and by no call for longer than a minute", async () => {
    first.came(true);
    expect(await after(0)).toBe(true);
    on = false;
    first.begin();
    void first.over().then(() => { on = true; });
    first.came(false);
    expect([await after(59_000), await after(1_100)]).toEqual([false, true]);
  });
  it("ends with the process, and is not held back before anything began", async () => {
    life.abort();
    expect(await after(0)).toBe(true);
    on = false;
    void new FirstAnswer(new AbortController().signal).over().then(() => { on = true; });
    expect(await after(0)).toBe(true);
  });
});

describe("the state in the first answer after a sleep", () => {
  type View = "in time" | "late" | "refused";
  let home: string, usdc: string, asked: string[], balance: View;
  /** What `ctx.news` does. */
  let news: () => Promise<boolean>;
  beforeEach(() => {
    [home, usdc, asked, balance, news] = [mkdtempSync(join(tmpdir(), "bot-first-")), "5000000", [], "in time", async () => true];
    decideInChat(true, "BotsWallet");
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });
  const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
  function chat(jobs: object[] = [{ job: "job-1", title: "Three ropes", state: WITH_BUYER, deliverBy: null, pay: "1.90 USDC" }]): BotContext {
    const paths = botPaths(home);
    prepareFolders(paths);
    const reader = { call: async (_method: string, { localOnly }: { localOnly?: boolean }) => {
      const figures = { offline: false, backup: null, agents: [{ id: "bot", balanceKnown: true, balance: { lamports: "100000000", usdCents: null }, held: { lamports: "0", usdCents: null }, earn: { offers: [] },
        usdcBalance: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, units: usdc, lamports: usdc, usdCents: null } }], main: { usdcBalance: null, balance: { lamports: "0", usdCents: null } } };
      if (localOnly) return figures;
      asked.push("balance");
      if (balance === "late") await wait(60_000);
      if (balance === "refused") throw new Error("The network could not be reached.");
      return figures;
    } };
    const ctx = { agentId: "bot", bot: "BotsWallet", now: () => Date.now(), reader, limits: async () => null, log: () => {}, paths, notices: { unsaid: () => 0 }, chat: {}, signal: new AbortController().signal,
      events: { has: () => true, add: () => {}, last: () => [] }, asks: { list: () => [], open: () => {} }, news: () => news(),
      status: () => collectStatus({ version: "1", paths, network: "sandbox", setup: true, ready: true, ctx, modules: [{ name: "work", tools: [], status: async () => ({ jobs: jobs as never }) }], asks: ctx.asks as unknown as AskBook, events: ctx.events as unknown as EventStore }) } as unknown as BotContext;
    return ctx;
  }
  const said = async (ctx: BotContext): Promise<string> => {
    const answer = Promise.resolve(status.tools![0]!.run(ctx, {}, { session: "s" } as ToolCall)) as unknown as Promise<{ text: string }>;
    await vi.advanceTimersByTimeAsync(10_000);
    return (await answer).text;
  };

  const MONEY = "The bot's wallet has 5.00 USDC and 0.1 SOL.", NEW = "Nothing new.";
  const LATE = "The balance is still being read, so it may be from before.", REFUSED = "The balance could not be read right now, so it may be from before. What others did meanwhile is read.";
  const UNREAD = "What others did meanwhile is not read yet, the marketplace takes long to answer.", NOTHING = "The marketplace cannot be reached right now. These figures may be old.";
  it.each<[string, View, "read" | "not read" | "none is out", string[], string[]]>([
    ["the balance and the job are there", "in time", "read", [NEW, MONEY], [LATE, REFUSED, UNREAD, NOTHING]],
    ["the balance is late and the job is read", "late", "read", [LATE, NEW, MONEY], [REFUSED, UNREAD, NOTHING]],
    ["the balance is refused and the job is read", "refused", "read", [REFUSED, NEW, MONEY], [LATE, UNREAD, NOTHING]],
    ["the balance is there and the job is not read", "in time", "not read", [UNREAD, MONEY], [LATE, REFUSED, NEW, NOTHING]],
    ["nothing is answered", "refused", "not read", [NOTHING, MONEY], [LATE, REFUSED, NEW]],
    ["the balance is refused and no job was out", "refused", "none is out", [NOTHING, MONEY], [LATE, REFUSED, UNREAD, NEW]],
  ])("says so when %s", async (_, view, job, says, not) => {
    [balance, news] = [view, async () => { if (job === "not read") throw new Error("not everything was read"); return job === "read"; }];
    const text = await said(chat(job === "none is out" ? [] : undefined));
    for (const words of says) expect(text).toContain(words);
    for (const words of not) expect(text).not.toContain(words);
  });

  it("reads the balance once, behind what others did, so pay that came in with it is there", async () => {
    news = async () => { asked.push("news"); await wait(3_000); usdc = "6900000"; return true; };
    expect(await said(chat())).toContain("The bot's wallet has 6.90 USDC and 0.1 SOL.");
    expect(asked).toEqual(["news", "balance"]);
  });

  it("asks for the balance anew while an earlier reading is on its way, because that one began before the last step", async () => {
    const ctx = chat();
    balance = "late";
    const before = ctx.status();
    await vi.advanceTimersByTimeAsync(1_000);
    // Money goes out. The wallet service reads its balance anew for whoever asks after that.
    [balance, usdc] = ["in time", "1000000"];
    expect((await ctx.status()).purse).toMatchObject({ usdc: "1.00 USDC" });
    await vi.advanceTimersByTimeAsync(10_000);
    await before;
  });
});
