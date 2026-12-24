/** Where a person has tapped on a card before, a yes in words moves no money: which kinds of requests that holds for, and one of them on a local chain. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ASK_KINDS, type AskHandler, type AskKind, type BotContext } from "../contract.js";
import { openAsks } from "../store/asks.js";
import { writeWhole } from "../store/lines.js";
import { stopBots } from "../testing/bot.js";
import { cardChat, toBot, type CardChat } from "../testing/cards.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { askDesk } from "./asks.js";
import { openChat, SOON_MS } from "./chat.js";

/** Whether words are enough for a yes to this kind. */
async function words(kind: AskKind, cards: "shown" | "tapped"): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "bot-tap-"));
  try {
    let sent = 0, now = Date.now();
    const handler: AskHandler = { kind,
      quote: async () => ({ quoteId: "q", expiresAt: now + 60_000, heading: "One step", lines: [], total: "it all", paidBy: "bot", fingerprint: "f", costs: [] }),
      approve: async (_ctx, _ask, _quote, owner) => { await owner("work.decide", {} as never); return { state: "done", outcome: "Done." }; },
      decline: async () => ({ state: "declined", outcome: "" }) };
    const book = openAsks(join(dir, "asks.json")), desk = askDesk([{ name: "m", tools: [], asks: [handler as never] }], book, async () => async () => { sent++; return {} as never; });
    const chat = openChat({ desk, now: () => now, secret: async () => "", alone: work => work() });
    const ctx = { now: () => now, paths: { home: dir }, events: { has: (key: string) => !key.startsWith("routine_goes:"), add: () => {} } } as unknown as BotContext, call = { session: "s", call: "", signal: new AbortController().signal, cards };
    const { id } = book.open({ kind, subject: "s", title: "One step", reason: "", by: "s", data: null });
    const { card } = await chat.answer(ctx, { ask: id, answer: "show" }, call);
    now += SOON_MS + 1;
    await chat.answer(ctx, { ask: id, answer: "yes" }, call);
    if (sent) return true;
    await chat.answer(ctx, { ask: id, answer: "yes" }, { ...call, tap: { mark: card!.mark, ms: 5_000 } });
    expect(sent).toBe(1);
    return false;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

it("is asked for by every kind that costs money, gives some back to a buyer, or lets the bot spend alone", { timeout: 60_000 }, async () => {
  for (const kind of ASK_KINDS) expect([kind, await words(kind, "tapped")]).toEqual([kind, ["changes", "turn_down", "deliver", "register", "retire_service", "top_up", "rate", "collect"].includes(kind)]);
  for (const kind of ASK_KINDS) expect([kind, await words(kind, "shown")]).toEqual([kind, true]);
});

let world: World, chat: CardChat | undefined;
afterEach(async () => { await chat?.close(); chat = undefined; await stopBots(); await world?.close(); decideInChat(false); }, 60_000);

describe.skipIf(worldMissing)("the deposit of a job", { timeout: 180_000 }, () => {
  it("goes to the buyer only with a tap once a person has tapped", async () => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), { bot, home, talk } = await newBot(world, { sol: 0.3, usdc: 5 });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
    const { task } = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const { data: { job } } = await eventually(async () => { const said = await talk("market_work", { action: "take", task: task! }); return said.data?.state === "yours" && said; }, "the job", 60_000);
    // Before the first yes on a card nobody knows whether a no there is a person's.
    writeWhole(home.paths.cards, JSON.stringify({ v: 1, clients: ["grok"] }) + "\n");
    chat = await cardChat({ paths: home.paths, version: "1", connect: toBot(() => bot), times: { waitMs: 200, soonMs: 100 } });
    const tap = async (action: "accept" | "decline") => { const card = await chat!.card(); await new Promise(resolve => setTimeout(resolve, 150)); card.tap(action); return card.text; };
    // The first hour is over. From here on whoever posted the job keeps the deposit when it is given back.
    await world.sleep(65 * 60_000);
    const asked = await eventually(async () => { const said = await chat!.tool("market_work", { action: "give_back", job, reason: "It says so in the text." }); return said.data?.state === "asked" && said; }, "the question", 60_000);
    // A no there leaves the question open.
    expect(await tap("decline")).toContain("The deposit of 0.30 USDC goes to the buyer.");
    await world.sleep(6_000);
    const said = await chat.tool("market_answer", { ask: asked.data.ask, answer: "yes" });
    expect(said).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(wordsOf(said)).toMatch(/^Nothing was sent\.\n[^]* only a tap there is their yes\./);
    expect(bot.ctx.asks.get(asked.data.ask)!.state).toBe("open");
    await tap("accept");
    await eventually(() => bot.ctx.asks.get(asked.data.ask)!.state === "done", "the tap", 60_000);
  });
});
