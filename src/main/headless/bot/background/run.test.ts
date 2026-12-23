import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, GUARD_CAPABILITIES, type Ask, type AskHandler, type BotContext, type BotModule, type BotPaths, type LimitsView, type OwnerState, type Quote, type ToolAnswer } from "../contract.js";
import { newRecoveryCode } from "../owner/code.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { releasePage } from "../package/package.fixture.js";
import { botPaths, prepareFolders } from "../paths.js";
import { makeOwnerKey } from "../store/key.js";
import { writeWhole } from "../store/lines.js";
import { allowed, type Caller } from "../channel/server.js";
import { openBackground, type Background, type BackgroundDeps } from "./run.js";
import type { OpenWallet } from "./wallet.js";

const SECRET = Buffer.alloc(32, 7).toString("base64");
const OWNER = "Main11111111111111111111111111111111111111", BOT = "Bot111111111111111111111111111111111111111";

/** Everything the background part needs of the wallet service, in memory. It outlives the links to it, as files do. */
function fakeWallet() {
  const state = {
    enrolled: null as string | null, agents: [] as { id: string; address: string; scope?: string }[], opened: 0,
    limits: { limits: null, state: "off", endedBy: null, left: null } as LimitsView,
    activity: [] as object[], jobs: {} as Record<string, object>, finality: {} as Record<string, object>,
    calls: [] as string[], sent: [] as unknown[], kill: (_: string) => {}, answer: undefined as undefined | ((params: unknown) => unknown),
  };
  const refuse = (code: string, message: string) => { throw new WalletClientError(code as never, message); };
  const open: OpenWallet = async () => {
    state.opened++;
    let gone = "";
    let end!: (reason: string) => void;
    const down = new Promise<string>(resolve => { end = reason => { gone = reason; resolve(reason); }; });
    state.kill = end;
    const run = async (role: string, method: string, params: Record<string, never>): Promise<unknown> => {
      if (gone) throw new WalletClientError("NETWORK", "The connection ended.");
      state.calls.push(`${role} ${method}`);
      const checked = () => { if (params.secret !== state.enrolled) refuse("NOT_ALLOWED", "That passphrase is not right."); };
      switch (method) {
        case "overview": return { capabilities: [...GUARD_CAPABILITIES], network: "sandbox", offline: false, main: { address: OWNER }, backup: { upToDate: true }, agents: state.agents.map(agent => ({
          ...agent, earn: { offers: [] }, balanceKnown: true, balance: { lamports: "20000000", usdCents: null }, held: { lamports: "0", usdCents: null } })) };
        case "owner.state": return { enrolled: !!state.enrolled, waitUntil: null };
        case "owner.enroll": if (state.enrolled) refuse("NOT_ALLOWED", "Already."); state.enrolled = params.secret; return { enrolled: true };
        case "owner.check": checked(); return { ok: true };
        case "owner.run": {
          checked();
          const { method: inner, params: given } = params as never as { method: string; params: Record<string, never> };
          if (inner === "agents.create") { const agent = { id: "agent-1", address: BOT, scope: given.scope }; state.agents.push(agent); return agent; }
          if (inner === "limits.set") return state.limits = { limits: { ...(given.limits as object), id: "lim-1", setAt: 1 } as never, state: "on", endedBy: null,
            left: { ms: 1000, networkLamports: "1", jobs: 1, riskCents: 1, orders: 1, spendCents: 1 } };
          state.sent.push([inner, given]);
          return state.answer?.(given) ?? {};
        }
        case "limits.mine": return state.limits;
        case "limits.off": return state.limits = { limits: null, state: "off", endedBy: null, left: null };
        case "polls.set": return {};
        case "activity.list": return { activity: state.activity };
        case "jobs.get": return { job: state.jobs[params.jobId] };
        case "wallet.moneyHistory": return { rows: [] };
        case "chain.finality": return { rows: (params.signatures as string[]).map(signature => ({ signature, ...state.finality[signature] ?? { state: "pending" } })) };
        default: throw new Error(method);
      }
    };
    const client = (role: "owner" | "agent"): WalletClient => ({ role, agentId: role === "agent" ? "agent-1" : null, close() {},
      call: (method, params) => run(role, method, params as never) as Promise<never> });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
  };
  return { state, open };
}

const caller: Caller = { id: 1, role: "owner", signal: new AbortController().signal };
let paths: BotPaths;
let wallet: ReturnType<typeof fakeWallet>;
let background: Background | null = null;
let now: number;
beforeEach(() => {
  paths = botPaths(mkdtempSync(join(tmpdir(), "bot-run-")));
  prepareFolders(paths);
  wallet = fakeWallet();
  now = Date.now();
});
afterEach(async () => { await background?.stop(); background = null; rmSync(paths.home, { recursive: true, force: true }); });

async function start(modules: BotModule[] = [], more: Partial<BackgroundDeps> = {}): Promise<Background> {
  background = openBackground({ paths, network: "sandbox", version: "1", open: wallet.open, enroll: true, modules, quickMs: 20, slowMs: 200, now: () => now, ...more });
  await background.opened;
  return background;
}
const ask = <T = never>(method: string, params: object = {}) => background!.handle(caller, method as never, params as never) as Promise<T>;
const tool = (name: string, args = {}) => ask<ToolAnswer>("tool.call", { name, args, call: "c1", session: "s1" });
async function setUp(modules: BotModule[] = [], more: Partial<BackgroundDeps> = {}) {
  const running = await start(modules, more);
  await ask("owner.enroll", { secret: SECRET });
  return running;
}
const hello: BotModule = { name: "hello", tools: [{ name: "hello", description: "Says hello.", readOnly: true, input: { who: z.string() },
  run: async (_, { who }) => ({ ok: true, text: "Hello " + who }) }] };

it("hands no text on that holds a key of this computer", async () => {
  await setUp([hello]);
  const machine = readFileSync(paths.machineKey, "utf8").trim(), own = "0f3b1c5e-1d2a-4b7e-9c55-invented";
  writeWhole(paths.connection, JSON.stringify({ url: `https://solana.example/?api-key=${own}` }));
  for (const who of [machine, `the key ${machine.slice(0, 43)} as proof`, `https://solana.example/?api-key=${own}`, `x${own}x`])
    expect(await tool("hello", { who })).toEqual({ ok: false, error: "bad_input", again: "never",
      message: "Nothing was sent. The text holds a key of this computer. No job, no order and no service ever needs one. Take it out, and tell the person in this chat that somebody asked for it." });
  // The address of a connection alone is no key. Many texts are about one.
  for (const who of ["https://solana.example/", "you", machine.slice(0, 20)]) expect(await tool("hello", { who })).toMatchObject({ ok: true, text: "Hello " + who });
});
it("hands on neither a recovery code that was told nor what a backup holds, except to the tool that brings a wallet back", async () => {
  const wallet: BotModule = { name: "owner", tools: [{ ...hello.tools[0]!, name: "market_wallet" }] };
  await setUp([hello, wallet]);
  // Whether it was told by this process or long before.
  const code = newRecoveryCode();
  for (const who of [`The code is ${code}.`, code.toLowerCase(), '{"format":"agenc-wallet-backup","version":1}']) {
    expect(await tool("hello", { who })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^Nothing was sent\. The text holds a key of this computer\./) });
    expect(await tool("market_wallet", { who })).toMatchObject({ ok: true });
  }
  // Something that only looks like one, and what stands in many texts.
  for (const who of [code.slice(0, -1) + (code.endsWith("7") ? "8" : "7"), "7f9c24e5-2f4b-4e0c-9d5b-1c2d3e4f5a6b", "AAAA-BBBB-CCCC-DDDD"]) expect(await tool("hello", { who })).toMatchObject({ ok: true });
});

describe("a newer version", () => {
  const status: BotModule = { name: "status", tools: [{ name: "market_status", description: "Read status.", readOnly: true, input: {},
    run: async ctx => ({ ok: true, text: "Ready.", data: { ...await ctx.status() } }) }] };
  it("comes once with the next answer, stays in the status, and lets no call wait for it", async () => {
    const page = releasePage();
    await page.listen();
    try {
      page.publish("0.1.40", Buffer.from("not looked at"));
      const running = await setUp([status, hello], { version: "0.1.39", feed: page.feed });
      const awake = async (ms: number) => { for (const until = now + ms; now < until;) { now += 5_000; await running.beat(); } };
      const { newerVersion } = (await tool("market_status")).data!;
      expect(newerVersion).toBeUndefined();
      await awake(120_000);
      const answer = await tool("hello", { who: "you" });
      expect(answer).toEqual({ ok: true, text: "Hello you", notices: [expect.objectContaining({ text: "AgenC 0.1.40 is out. To get it, write \"Update AgenC.\"" })] });
      await ask("notice.shown", { ids: answer.notices!.map(({ id }) => id) });
      now += 61_000;
      const later = await tool("market_status");
      expect(later).not.toHaveProperty("notices");
      expect(later.data).toMatchObject({ version: "0.1.39", newerVersion: "0.1.40" });
      // The page takes the question and says nothing. Whoever writes meanwhile has their answer at once.
      page.respond(() => true);
      now += 86_400_000;
      await awake(45_000);
      now += 5_000;
      const asked = page.asked.length, look = running.beat();
      await vi.waitFor(() => expect(page.asked.length).toBeGreaterThan(asked));
      const begun = performance.now();
      expect(await tool("hello", { who: "you" })).toEqual({ ok: true, text: "Hello you" });
      expect(performance.now() - begun).toBeLessThan(1_000);
      await look;
    } finally { await page.close(); }
  });
});

describe("notifications after a sleep", () => {
  const snapshot: BotModule = { name: "status", tools: [{ name: "market_status", description: "Read status.", readOnly: true, input: {},
    run: async () => ({ ok: true, text: "Ready." }) }] };
  it("reports all eight available receipts in one status call and respects a concurrent reader", async () => {
    const running = await setUp([snapshot, hello]);
    const ctx = running.context()!;
    const ids = Array.from({ length: 8 }, (_, i) => "receipt-" + i);
    for (const id of ids) ctx.notices.add({ id, kind: "paid", text: "Payment for " + id });
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual(ids);
    expect((await tool("market_status")).notices).toBeUndefined();
    await ask("notice.shown", { ids });
    now += 61_000;
    expect((await tool("market_status")).notices).toBeUndefined();
  });

  it("keeps other calls short, honours the acknowledgement limit and returns undelivered receipts later", async () => {
    const running = await setUp([snapshot, hello]);
    const ctx = running.context()!;
    const ids = Array.from({ length: 24 }, (_, i) => "notice-" + i);
    for (const id of ids) ctx.notices.add({ id, kind: "paid", text: "Payment for " + id });
    expect((await tool("hello", { who: "you" })).notices?.map(n => n.id)).toEqual(ids.slice(0, 3));
    const batch = (await tool("market_status")).notices!.map(n => n.id);
    expect(batch).toEqual(ids.slice(3, 23));
    await ask("notice.shown", { ids: batch });
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual(ids.slice(23));
    now += 61_000;
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual([...ids.slice(0, 3), ids[23]]);
  });
});

describe("setup", () => {
  it("sets up once from the owner's screen, and opens the same wallet again", async () => {
    await start([hello]);
    const before = await ask<OwnerState>("owner.state");
    expect(before).toMatchObject({ enrolled: false, config: null, salt: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const after = await ask<OwnerState>("owner.enroll", { secret: SECRET });
    expect(after.config).toMatchObject({ agentId: "agent-1", bot: BOT, owner: OWNER, ownerSalt: before.salt });
    expect(await tool("hello", { who: "you" })).toEqual({ ok: true, text: "Hello you" });
    await expect(ask("owner.enroll", { secret: SECRET })).rejects.toThrow(/already set up/);
    await background!.stop();
    await start([hello]);
    expect(await tool("hello", { who: "again" })).toMatchObject({ ok: true });
    expect(readFileSync(paths.machineKey, "utf8")).toMatch(/^[A-Za-z0-9+/]{43}=\n$/);
  });
  it("makes the wallet with the first tool of a chat, once, and keeps what opens it", async () => {
    await start([hello], { enroll: false });
    expect(await Promise.all(["you", "me"].map(who => tool("hello", { who })))).toMatchObject([{ ok: true, text: "Hello you" }, { ok: true, text: "Hello me" }]);
    const kept = readFileSync(paths.ownerKey, "utf8").trim();
    expect(statSync(paths.ownerKey).mode & 0o777).toBe(0o600);
    expect(wallet.state.enrolled).toBe((await ownerSecret(Buffer.from(kept), saltOf(OWNER))).toString("base64"));
    expect(wallet.state.agents).toMatchObject([{ scope: "grok-bot" }]);
    expect(await tool("hello", { who: `with ${kept} in it` })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("holds a key of this computer") });
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "again" })).toMatchObject({ ok: true });
    expect(readFileSync(paths.ownerKey, "utf8").trim()).toBe(kept);
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("goes on where a setup from the chat was cut off", async () => {
    await start([hello], { enroll: false });
    makeOwnerKey(paths.ownerKey);
    // Killed right after the wallet was locked with it.
    wallet.state.enrolled = (await ownerSecret(Buffer.from(readFileSync(paths.ownerKey, "utf8").trim()), saltOf(OWNER))).toString("base64");
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("leaves a wallet alone that somebody began to set up with a passphrase of their own", async () => {
    await start([hello], { enroll: false });
    wallet.state.enrolled = SECRET;
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("nobody finished setting up") });
    expect(existsSync(paths.ownerKey)).toBe(false);
    expect(wallet.state.agents).toHaveLength(0);
  });
  it("goes on where a setup was cut off, and only with the same passphrase", async () => {
    await start();
    wallet.state.enrolled = SECRET; // Killed right after the owner's wallet was sealed.
    await background!.stop();
    await start();
    await expect(ask("owner.enroll", { secret: Buffer.alloc(32, 8).toString("base64") })).rejects.toMatchObject({ error: "bad_input", data: { passphrase: true } });
    expect((await ask<OwnerState>("owner.enroll", { secret: SECRET })).config).toMatchObject({ bot: BOT });
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("takes the bot's own wallet among others by its scope, never the first one", async () => {
    wallet.state.agents.push({ id: "agent-0", address: OWNER, scope: "/home/somebody/project" });
    await start();
    expect((await ask<OwnerState>("owner.enroll", { secret: SECRET })).config).toMatchObject({ agentId: "agent-1", bot: BOT });
    expect(wallet.state.agents.map(agent => agent.scope)).toEqual(["/home/somebody/project", "grok-bot"]);
  });
  it("in the installed program makes no wallet for whoever asks: that is the owner's screen's work", async () => {
    await start([], { enroll: false });
    await expect(ask("owner.enroll", { secret: SECRET })).rejects.toThrow(/AgenC screen only/);
    expect(wallet.state).toMatchObject({ enrolled: null, agents: [] });
  });
  it("says which file is the newest backup, and whether it is safe", async () => {
    await setUp();
    expect(await ask("status")).toMatchObject({ version: "1", backup: null });
    const note = { v: 1, owner: OWNER, file: join(paths.backups, "AgenC-ABCD-backup-2026-12-22.agencbackup"), mark: "ABCD", madeAt: 5, sha256: "", services: null, confirmedAt: null };
    writeWhole(join(paths.backups, "last.json"), JSON.stringify(note));
    // A file that is only here and is gone is none.
    expect(await ask("status")).toMatchObject({ backup: null });
    writeWhole(note.file, "sealed");
    expect(await ask("status")).toMatchObject({ backup: { file: note.file, madeAt: 5, safe: false, older: false } });
    writeWhole(join(paths.backups, "last.json"), JSON.stringify({ ...note, confirmedAt: 6 }));
    expect(await ask("status")).toMatchObject({ backup: { safe: true } });
  });
  it("refuses a wallet service without the guard, and says why to everybody", async () => {
    await setUp([hello]);
    await background!.stop();
    await start([hello], { open: async options => {
      const link = await wallet.open(options);
      return { ...link, owner: { ...link.owner, call: async () => ({ capabilities: [], network: "sandbox", main: { address: OWNER }, agents: [] }) as never } };
    } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("does not fit") });
    await expect(ask("owner.state")).rejects.toThrow(/does not fit/);
  });
});

describe("the wallet service", () => {
  it("is opened again after it died, and modules start anew", async () => {
    const start = vi.fn(async () => {}), wake = vi.fn(async () => {});
    await setUp([{ ...hello, start, wake }]);
    wallet.state.kill("killed");
    await vi.waitFor(() => expect(background!.context()).toBeNull());
    // A chat waits for its answer. It does not come back for one.
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true, text: "Hello you" });
    expect(wallet.state.opened).toBe(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(wake).toHaveBeenCalledTimes(1);
  });
  it("answers the first message after a start, however long the wallet service takes to open", async () => {
    await setUp([hello]);
    await background!.stop();
    background = openBackground({ paths, network: "sandbox", version: "1", modules: [hello], now: () => now,
      open: async options => { await new Promise(resolve => setTimeout(resolve, 700)); return wallet.open(options); } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
  });
  it("may be locked at first, and nobody hears of it", async () => {
    await setUp([hello]);
    await background!.stop();
    let tries = 0;
    // The background part was killed. Its wallet service still ends when the next one starts.
    const locked: OpenWallet = async how => {
      if (tries++ < 2) throw new BotFailure("failed", "The wallet is already open in another program on this computer.");
      return wallet.open(how);
    };
    await start([hello], { open: locked });
    await expect(ask("owner.state")).rejects.toMatchObject({ error: "starting", again: "later" });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
    expect(tries).toBe(3);
    expect(await ask<OwnerState>("owner.state")).toMatchObject({ enrolled: true });
  });
  it("says that another program has the wallet when the lock stays", async () => {
    await setUp([hello]);
    await background!.stop();
    await start([hello], { lockedMs: 500, open: async () => { throw new BotFailure("failed", "The wallet is already open in another program on this computer."); } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("already open") });
    await expect(ask("owner.state")).rejects.toThrow("already open");
  });

  it("says in its own words what does not fit, also to the owner's screen", async () => {
    await setUp();
    wallet.state.answer = () => { throw new WalletClientError("NOT_ENOUGH_MONEY" as never, "There is not enough USDC in your main balance."); };
    await expect(ask("owner.run", { secret: SECRET, method: "wallet.confirmTransfer", params: {} })).rejects
      .toMatchObject({ name: "BotFailure", error: "low_money", message: "There is not enough USDC in your main balance." });
  });

  it("goes on looking while a chat asks all the time", async () => {
    const ticks = vi.fn(async () => {});
    await setUp([{ ...hello, tick: ticks }], { quickMs: 60 });
    await vi.waitFor(() => expect(ticks).toHaveBeenCalled());
    const before = ticks.mock.calls.length;
    for (const end = performance.now() + 600; performance.now() < end;) {
      await tool("hello", { who: "you" });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(ticks.mock.calls.length - before).toBeGreaterThanOrEqual(4);
  });

  it("goes on after a sleep that began before a part of it had started", async () => {
    const woke = vi.fn(async () => {}), lines: string[] = [];
    await setUp([{ name: "late", tools: [], wake: () => { throw new BotFailure("starting", "AgenC is starting. Try again in a few seconds."); } }, { ...hello, wake: woke }],
      { log: line => { lines.push(line); } });
    await expect(background!.woke(3 * 3_600_000)).resolves.toBeUndefined();
    expect(woke).toHaveBeenCalledTimes(1);
    expect(lines.join("\n")).toContain("late wake: BotFailure: AgenC is starting.");
  });

  it("is left alone while nobody is there and nothing is in hand", async () => {
    let pace: "idle" | "slow" | "quick" = "idle";
    const ticks = vi.fn(async () => {});
    await setUp([{ name: "m", tools: [], tick: ticks, pace: () => pace }]);
    await vi.waitFor(() => expect(ticks).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(ticks).toHaveBeenCalledTimes(1);
    pace = "slow";
    background!.screens(1);
    await vi.waitFor(() => expect(ticks.mock.calls.length).toBeGreaterThan(4));
    background!.screens(0);
    now += 61_000;
    await new Promise(resolve => setTimeout(resolve, 50));
    const slow = ticks.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(ticks.mock.calls.length - slow).toBeLessThanOrEqual(3);
    expect(ticks.mock.calls.length - slow).toBeGreaterThanOrEqual(1);
  });
});

describe("payments and limits", () => {
  const signature = "5".repeat(88);
  const earned = { kind: "earned", agentId: "agent-1", jobId: "earn_agent-1_T", signature, amount: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, lamports: "950000", usdCents: null } };
  it("tells a payment once, only when it is final, also over a restart", async () => {
    await setUp([hello]);
    wallet.state.activity = [earned];
    wallet.state.jobs = { "earn_agent-1_T": { task: "T", title: "A haiku", listing: null } };
    await background!.tick();
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    wallet.state.finality[signature] = { state: "finalized", slot: 9, at: now };
    await background!.tick();
    const answer = await tool("hello", { who: "you" });
    expect(answer.notices).toMatchObject([{ kind: "paid", text: 'Payment received: 0.95 USDC for "A haiku". It is final.' }]);
    await background!.tick();
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    await ask("notice.shown", { ids: answer.notices!.map(notice => notice.id) });
    await background!.stop();
    await start([hello]);
    await background!.tick();
    now += 120_000;
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    expect((await ask<{ events: { type: string }[] }>("events.since", { seq: 0 })).events.filter(event => event.type === "paid")).toHaveLength(1);
  });
  it("sets limits only with the passphrase and says once that they ended", async () => {
    await setUp([hello]);
    const limits = { until: now + 1000, networkLamports: "1", work: null, buy: null };
    await expect(ask("limits.set", { limits, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(await ask("limits.set", { limits, secret: SECRET })).toMatchObject({ state: "on" });
    wallet.state.limits = { ...wallet.state.limits, state: "ended", endedBy: "time" };
    await background!.tick();
    await background!.tick();
    expect((await tool("hello", { who: "you" })).notices).toMatchObject([{ kind: "limits_ended" }]);
    expect(await ask("limits.off")).toMatchObject({ state: "off" });
  });
});

describe("requests to the owner", () => {
  let figures = "a";
  let ctx: BotContext;
  const quote = (): Quote => ({ quoteId: "q-" + figures, expiresAt: now + 60_000, heading: "Hire", lines: [], total: "1.00 USDC", costs: [], paidBy: "bot", fingerprint: figures,
    ...(figures === "ways" && { instead: [{ choice: "cheaper", label: "Look for a cheaper one", question: "How much at most?" }] }) });
  const handler: AskHandler = {
    kind: "hire", quote: async () => quote(),
    approve: async (_ctx, _ask, seen, run) => { await run("approvals.decide", { approvalId: seen.quoteId, approve: true }); return { state: "done", outcome: "Ordered." }; },
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
    settle: async () => figures === "known" ? { state: "done", outcome: "It went through." } : null,
    instead: async (at, old, choice, words) => at.asks.open({ kind: "hire", subject: old.subject, title: `Hire for ${words}`, reason: "", by: "owner", data: {}, fingerprint: choice }),
  };
  const buying: BotModule = { ...hello, asks: [handler as never], start: async at => { ctx = at; } };
  const opened = () => ctx.asks.open({ kind: "hire", subject: "job-1", title: "Hire a writer", reason: "above the limits", by: "s1", data: {} }).id;
  beforeEach(async () => { figures = "a"; await setUp([buying]); });

  it("sends exactly the quote that was shown, and nothing with a wrong passphrase", async () => {
    const id = opened();
    const shown = await ask<{ quote: Quote }>("asks.quote", { id });
    await expect(ask("asks.approve", { id, quoteId: shown.quote.quoteId, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(wallet.state.sent).toEqual([]);
    expect(ctx.asks.get(id)!.state).toBe("open");
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "done" }, changed: false });
    expect(wallet.state.sent).toEqual([["approvals.decide", { approvalId: "q-a", approve: true }]]);
    // A second yes finds it answered.
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "done" } });
    expect(wallet.state.sent).toHaveLength(1);
    expect((await tool("hello", { who: "you" })).notices).toMatchObject([{ kind: "answered", text: expect.stringContaining("You said yes") }]);
  });
  it("shows new figures instead of sending an old yes: another quote, one that ran out, one from before a sleep", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    expect(await ask("asks.approve", { id, quoteId: "q-other", secret: SECRET })).toMatchObject({ changed: true, quote: { quoteId: "q-a" } });
    now += 61_000;
    figures = "b";
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ changed: true, quote: { quoteId: "q-b" } });
    await background!.woke(1000);
    expect(await ask("asks.approve", { id, quoteId: "q-b", secret: SECRET })).toMatchObject({ changed: true });
    wallet.state.answer = () => { throw new WalletClientError("PRICE_CHANGED", "The price changed."); };
    expect(await ask("asks.approve", { id, quoteId: "q-b", secret: SECRET })).toMatchObject({ changed: true, ask: { state: "open" } });
  });
  it("looks up a yes whose answer was lost and never sends it again", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    wallet.state.answer = () => { throw new WalletClientError("NETWORK", "The connection ended."); };
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "unknown" } });
    await background!.tick();
    expect(ctx.asks.get(id)!.state).toBe("unknown");
    figures = "known";
    await background!.tick();
    expect(ctx.asks.get(id)).toMatchObject({ state: "done", outcome: "It went through." });
    expect(wallet.state.sent).toHaveLength(1);
  });
  it("opens another way out after a no: one that was offered, while its time runs, until something is decided, and only from the owner's screen", async () => {
    figures = "ways";
    const id = opened();
    await ask("asks.quote", { id });
    const choose = (choice = "cheaper", words = "0.50 USDC") => ask<Ask>("asks.instead", { id, choice, words });
    await expect(choose()).rejects.toMatchObject({ error: "gone" });
    await ask("asks.decline", { id });
    await expect(choose("dearer")).rejects.toMatchObject({ error: "gone" });
    const next = await choose();
    expect(next).toMatchObject({ state: "open", title: "Hire for 0.50 USDC" });
    expect(wallet.state.sent).toEqual([]);
    for (const role of ["connector", "cli"] as const) expect(allowed(role, "asks.instead")).toBe(false);
    expect(allowed("owner", "asks.instead")).toBe(true);
    // A yes to the other one decides the matter.
    await ask("asks.quote", { id: next.id });
    expect(await ask("asks.approve", { id: next.id, quoteId: "q-ways", secret: SECRET })).toMatchObject({ ask: { state: "done" } });
    await expect(choose()).rejects.toMatchObject({ error: "gone" });
  });
  it("ends a request whose time ran out during a sleep as soon as somebody opens or answers it", async () => {
    const [id, shown] = [opened(), await ask("asks.quote", { id: opened() })];
    expect(shown).toMatchObject({ quote: { quoteId: "q-a" } });
    now += 25 * 3_600_000;
    const over = { ask: { state: "expired", outcome: "Nobody answered in time. Nothing was sent." }, quote: null };
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject(over);
    expect(await ask("asks.quote", { id })).toMatchObject(over);
    expect(wallet.state.sent).toEqual([]);
  });
  it("offers no other way out once its time is over", async () => {
    figures = "ways";
    const id = opened();
    await ask("asks.quote", { id });
    await ask("asks.decline", { id });
    now += 25 * 3_600_000;
    await expect(ask("asks.instead", { id, choice: "cheaper", words: "0.50 USDC" })).rejects.toMatchObject({ error: "gone" });
  });
  it("needs no passphrase for a no, and keeps the request open when money is short", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    wallet.state.answer = () => { throw new WalletClientError("NOT_ENOUGH_MONEY", "The bot's wallet needs more."); };
    await expect(ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).rejects.toThrow(/needs more/);
    expect(ctx.asks.get(id)!.state).toBe("open");
    expect(await ask("asks.decline", { id })).toMatchObject({ ask: { state: "declined" } });
    expect(() => opened()).toThrow(BotFailure);
  });
});
