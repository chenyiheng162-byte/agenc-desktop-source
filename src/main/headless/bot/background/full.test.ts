/** The reminder about a wallet that holds more than its work needs, with the background part and a wallet service in memory. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { Caller } from "../channel/server.js";
import { GUARD_CAPABILITIES, type BotModule, type BotPaths, type LimitsView, type ToolAnswer } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { status } from "../status/module.js";
import { writeWhole } from "../store/lines.js";
import { openBackground, type Background } from "./run.js";
import type { OpenWallet } from "./wallet.js";

const DAY = 86_400_000, caller: Caller = { id: 1, role: "connector", signal: new AbortController().signal };
const OFF: LimitsView = { limits: null, state: "off", endedBy: null, left: null };
let paths: BotPaths, background: Background, now: number, holds: { usdc: string | null; sol: string }, limits: LimitsView, enrolled: boolean;

/** Only what a look at the balance needs. */
const open: OpenWallet = async () => {
  let end!: (why: string) => void;
  const down = new Promise<string>(resolve => { end = resolve; });
  const call = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case "owner.enroll": enrolled = true; return {};
      case "owner.state": return { enrolled, waitUntil: null };
      case "owner.run": return params.method === "agents.create" ? { id: "agent-1", address: "Bot111111111111111111111111111111111111111", scope: "grok-bot" } : call(params.method as string, params.params as never);
      case "limits.mine": return limits;
      case "overview": return { capabilities: [...GUARD_CAPABILITIES], network: "sandbox", offline: false, backup: { upToDate: true }, main: { address: "Main11111111111111111111111111111111111111", balanceKnown: true, balance: { lamports: "0", usdCents: null }, usdcBalance: null },
        agents: enrolled ? [{ id: "agent-1", address: "Bot111111111111111111111111111111111111111", scope: "grok-bot", earn: { offers: [] }, balanceKnown: true, balance: { lamports: holds.sol, usdCents: null }, held: { lamports: "0", usdCents: null },
          usdcBalance: holds.usdc === null ? null : { mint: USDC_MINT, decimals: 6, units: holds.usdc, lamports: holds.usdc, usdCents: null }, usdcHeld: null }] : [] };
      case "activity.list": return { activity: [] };
      default: return {};
    }
  };
  const client = (role: "owner" | "agent"): WalletClient => ({ role, agentId: role === "agent" ? "agent-1" : null, close() {}, call: (method, params) => call(method, (params ?? {}) as never) as Promise<never> });
  return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
};
/** Its name is the one of a tool that brings no figures of its own. */
const other: BotModule = { name: "other", tools: [{ name: "market_buy", description: "", readOnly: true, input: { action: z.string(), asks: z.boolean().optional() }, run: async (_, { asks }) => ({ ok: true, text: "Done.", ...(asks ? { data: { state: "asked" } } : {}) }) }] };
const wallet: BotModule = { name: "wallet", tools: [{ name: "market_wallet", description: "", readOnly: true, input: { action: z.string() }, run: async () => ({ ok: true, text: "It has money." }) }] };

/** The background part begins, as after a start of the computer. */
async function start(): Promise<void> {
  background = openBackground({ paths, network: "sandbox", version: "1", open, modules: [status, other, wallet], quickMs: 60_000, slowMs: 60_000, now: () => now });
  await background.opened;
}
function newHome(): void {
  paths = botPaths(mkdtempSync(join(tmpdir(), "bot-full-")));
  prepareFolders(paths);
  enrolled = false;
}
beforeEach(async () => {
  newHome();
  [now, holds, limits] = [Date.UTC(2026, 11, 23), { usdc: "62400000", sol: "100000000" }, OFF];
  await start();
  // The first tool of a chat makes the wallet. It holds nothing worth a word yet.
  const had = holds;
  holds = { usdc: "0", sol: "0" };
  await ask("market_status");
  holds = had;
});
afterEach(async () => { await background.stop(); rmSync(paths.home, { recursive: true, force: true }); });
let calls = 0;
const ask = async (name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> => background.handle(caller, "tool.call", { name, args, call: `c${++calls}`, session: "chat" }) as Promise<ToolAnswer>;
/** What an answer says beside itself. The chat has it then, as the connector reports it. */
async function told(name = "market_wallet", args: Record<string, unknown> = { action: "show" }): Promise<string[]> {
  const { ok, notices = [] } = await ask(name, args);
  expect(ok).toBe(true);
  await background.handle(caller, "notice.shown", { ids: notices.map(({ id }) => id) });
  return notices.map(({ text }) => text);
}
const REST = "Keep only what it needs here. Tell me your own wallet's address and I send the rest there.";

describe("a wallet that holds more than its work needs", () => {
  it("is named once, beside an answer about money", async () => {
    expect(await told("market_buy", { action: "list" })).toEqual([]);
    expect(await told()).toEqual([`Your bot holds 62.40 USDC. ${REST}`]);
    for (const [name, args] of [["market_wallet", { action: "show" }], ["market_wallet", { action: "history" }], ["market_status", {}]] as const) expect(await told(name, args)).toEqual([]);
  });
  it.each([["market_status", {}], ["market_wallet", { action: "history" }]] as const)("is named by %s too", async (name, args) => { expect(await told(name, args)).toEqual([`Your bot holds 62.40 USDC. ${REST}`]); });
  it("is named from more than 50.00 USDC or half a SOL on, with what is too much alone", async () => {
    holds = { usdc: "50000000", sol: "500000000" };
    expect(await told()).toEqual([]);
    holds = { usdc: "50000000", sol: "720000000" };
    expect(await told()).toEqual([`Your bot holds 0.72 SOL. ${REST}`]);
    now += 8 * DAY;
    holds = { usdc: "50010000", sol: "500000001" };
    expect(await told()).toEqual([`Your bot holds 50.01 USDC and 0.5 SOL. ${REST}`]);
  });
  it("is named again after a week", async () => {
    expect(await told()).toHaveLength(1);
    now += 7 * DAY - 1;
    expect(await told()).toEqual([]);
    now += 1;
    expect(await told()).toHaveLength(1);
    expect(await told()).toEqual([]);
  });
  it("is named again when 50.00 USDC more came in, counted from the least that was there since", async () => {
    expect(await told()).toHaveLength(1);
    holds.usdc = "112390000";
    expect(await told()).toEqual([]);
    holds.usdc = "112400000";
    expect(await told()).toEqual([`Your bot holds 112.40 USDC. ${REST}`]);
    // Most of it went out, and other money came in.
    holds.usdc = "10000000";
    expect(await told()).toEqual([]);
    holds.usdc = "59990000";
    expect(await told()).toEqual([]);
    holds.usdc = "60000000";
    expect(await told()).toEqual([`Your bot holds 60.00 USDC. ${REST}`]);
  });
  it("stays known after AgenC started again, and comes again when nobody got the answer", async () => {
    expect((await ask("market_wallet", { action: "show" })).notices).toHaveLength(1);
    // Another chat asks in the same moment.
    expect((await ask("market_wallet", { action: "show" })).notices).toBeUndefined();
    now += 61_000;
    expect(await told()).toHaveLength(1);
    await background.stop();
    await start();
    expect(await told()).toEqual([]);
  });
  it("is named beside the receipt of money that came in, whatever the bot was asked", async () => {
    background.context()!.notices.add({ id: "paid:1", kind: "paid", text: "Payment received: 20.00 USDC for \"Sort a list\". It is final." });
    expect(await told("market_buy", { action: "list" })).toEqual(["Payment received: 20.00 USDC for \"Sort a list\". It is final.", `Your bot holds 62.40 USDC. ${REST}`]);
  });
  it("is not named beside the receipt of money that went out", async () => {
    background.context()!.notices.add({ id: "sent:1", kind: "spent", text: "Sent: 10.00 USDC." });
    expect(await told("market_buy", { action: "list" })).toEqual(["Sent: 10.00 USDC."]);
  });
  it("is not named beside a question, in a run of a routine, or while something waits for a yes", async () => {
    background.context()!.notices.add({ id: "paid:1", kind: "paid", text: "Payment received." });
    expect(await told("market_buy", { action: "pay", asks: true })).toEqual(["Payment received."]);
    expect(await told("market_status", { routine: true })).toEqual([]);
    now += 60_000;
    const waits = background.context()!.asks.open({ kind: "send", subject: "USDC", title: "Send 5.00 USDC out", reason: "", by: "chat", data: null });
    expect(await told()).toEqual([]);
    background.context()!.asks.close(waits.id, { state: "gone", outcome: "Nothing was sent." });
    expect(await told()).toEqual(["No longer possible: \"Send 5.00 USDC out\". Nothing was sent.", `Your bot holds 62.40 USDC. ${REST}`]);
  });
  it.each([["held", 0], ["taking", 0], ["sending", 0], ["delivered", 1]] as const)("waits until no job is in hand: %s", async (step, times) => {
    await background.stop();
    rmSync(paths.home, { recursive: true, force: true });
    newHome();
    writeWhole(join(paths.home, "state", "work.json"), JSON.stringify({ v: 1, jobs: [{ job: "job-00000001", task: "T", title: "Sort a list", step, acceptance: [], round: 0 }] }));
    await start();
    const answer = await ask("market_status");
    expect(answer).toMatchObject({ ok: true, text: expect.stringContaining("The bot's wallet has 62.40 USDC") });
    expect(answer.notices ?? []).toHaveLength(times);
  });
  it("leaves out what the person lets the bot spend on orders alone, and says nothing while the balance is not known", async () => {
    limits = { limits: { id: "l", setAt: now, until: now + DAY, networkLamports: "0", work: null, buy: { orders: 5, perOrderCents: 1_000, totalCents: 2_000, payAlone: true } }, state: "on", endedBy: null, left: { ms: DAY, networkLamports: "0", jobs: 0, riskCents: 0, orders: 5, spendCents: 2_000 } };
    expect(await told()).toEqual([]);
    holds.usdc = "70010000";
    expect(await told()).toEqual([`Your bot holds 70.01 USDC. ${REST}`]);
    now += 8 * DAY;
    holds.usdc = null;
    expect(await told()).toEqual([]);
  });
});
