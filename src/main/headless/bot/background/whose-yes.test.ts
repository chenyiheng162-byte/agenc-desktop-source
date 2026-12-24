/** What is no yes of the person sends nothing, in words and on a card, through the genuine wallet service on a local chain. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolCall } from "../contract.js";
import { stopBots } from "../testing/bot.js";
import { cardScene, SEEN, type CardChat, type ShownCard } from "../testing/cards.js";
import { wordsOf, type Answer } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { existsSync } from "node:fs";

vi.setConfig({ testTimeout: 120_000 });
let world: World, chats: CardChat[] = [];
afterEach(async () => { for (const chat of chats.splice(0)) await chat.close(); await stopBots(); await world?.close(); decideInChat(false); }, 60_000);
async function scene() {
  world = await startWorld();
  const made = await cardScene(world);
  ({ chats } = made);
  return made;
}
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe.skipIf(worldMissing)("in an app where nobody has tapped on a card yet", () => {
  it.each<[string, ((card: ShownCard) => void) | null]>([
    ["a decline", card => card.tap("decline")],
    ["a cancel", card => card.tap("cancel")],
    ["an error", card => card.fail()],
    ["a time-out", () => {}],
    ["an answer the model wrote", () => {}],
    ["a client without elicitation", null],
  ])("%s is no yes", async (name, happens) => {
    const { at, to, open, send, gone } = await scene();
    const chat = await open({ waitMs: 3_000, ...(name === "a time-out" && { staysMs: 2_500 }) }, happens ? {} : { capabilities: {} }), asked = chat.tool(...send("2"));
    if (happens) { const card = await chat.card(); await wait(SEEN); happens(card); }
    const said = await asked, { ask } = said.data;
    expect(said).toMatchObject({ ok: true, data: { state: "asked" } });
    // The whole question goes on in words.
    expect(wordsOf(said)).toContain(`Send 2.00 USDC out of the bot's wallet?\nTo: ${to}\n`);
    expect(wordsOf(said)).toContain(`bring their answer with market_answer, ask ${ask}.`);
    // What comes in the same breath was written by the model, and what only an app can say is no part of its tool.
    for (const more of [{}, {}, { tap: { mark: "{}", ms: 1 } }, { cards: "shown" }])
      expect(await chat.tool("market_answer", { ask, answer: "yes", ...more }), JSON.stringify(more)).not.toMatchObject({ ok: true });
    expect(await gone()).toBe(0n);
    expect(existsSync(at.home.paths.cards)).toBe(false);
    expect(at.bot.ctx.asks.get(ask)).toMatchObject({ state: "open" });
  });
});

describe.skipIf(worldMissing)("nothing is sent for", () => {
  type More = Pick<ToolCall, "cards" | "tap">;
  /** As the connector brings it: what a person wrote after they read the question, and a tap. */
  async function answers() {
    const made = await scene(), { at } = made;
    let calls = 0;
    const tool = (name: string, args: object, session = "chat-1", more: More = { cards: "shown" }) =>
      at.bot.ask("tool.call", { name, args: args as Record<string, unknown>, session, call: `${++calls}`, ...more }) as Promise<Answer>;
    const send = async (to: string, amount = "2") => { const said = await tool("market_wallet", { action: "send", to, amount, asset: "USDC" }); return { ask: said.data.ask as string, mark: said.card!.mark, text: said.card!.text }; };
    const writes = async (ask: string, session?: string) => { await world.sleep(60_000); return tool("market_answer", { ask, answer: "yes" }, session); };
    const taps = (ask: string, mark: string) => tool("market_answer", { ask, answer: "yes" }, "chat-1", { cards: "tapped", tap: { mark, ms: 30_000 } });
    return { ...made, tool, send, writes, taps };
  }

  it("a yes without a question", async () => {
    const { at, to, send, writes, taps, gone } = await answers(), { mark } = await send(to);
    for (const said of [await writes("ask-0000000000"), await taps("ask-0000000000", mark)]) expect(said).toMatchObject({ ok: false, error: "gone" });
    // One that waits, and nobody has heard of it.
    const { id } = at.bot.ctx.asks.open({ kind: "send", subject: "SOL", title: "Send 0.1 SOL out", reason: "", by: "chat-1", data: { to, asset: "SOL", units: "100000000" } });
    const before = await world.market.balance(to);
    expect(wordsOf(await writes(id))).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\.\nSend 0\.1 SOL out/);
    expect([await gone(), await world.market.balance(to)]).toEqual([0n, before]);
  });

  it("a yes to a stale question", async () => {
    const { to, send, writes, taps, gone } = await answers(), { ask, mark } = await send(to);
    await world.sleep(25 * 3_600_000);
    for (const said of [await taps(ask, mark), await writes(ask)]) expect(said).toMatchObject({ ok: false, error: "gone", message: "Nobody answered in time. Nothing was sent." });
    expect(await gone()).toBe(0n);
  });

  it("a yes to a replaced question", async () => {
    const { to, send, writes, taps, gone } = await answers(), first = await send(to, "2"), next = await send(to, "3");
    expect(next.ask).not.toBe(first.ask);
    expect(await taps(first.ask, first.mark)).toMatchObject({ ok: false, error: "gone", message: "Another request took its place: Send 3.00 USDC out. Nothing was sent." });
    expect(wordsOf(await writes(first.ask))).toMatch(/^This changed since the question, so nothing was sent\. It costs at most 3\.00 USDC and 0\.0022 SOL now, and it was at most 2\.00 USDC and 0\.0022 SOL\.\nSend 3\.00 USDC out/);
    expect(await gone()).toBe(0n);
    // The last wish counts.
    expect(await taps(next.ask, next.mark)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await gone()).toBe(3_000_000n);
  });

  it("a changed recipient", async () => {
    const { to, send, writes, taps, gone } = await answers(), { main: other } = await world.party("another", { sol: 1 }), theirs = () => world.market.usdc(other);
    const first = await send(to), next = await send(other);
    expect([first.text.includes(to), next.text.includes(other), next.text.includes(to)]).toEqual([true, true, false]);
    const said = await taps(next.ask, first.mark);
    expect(wordsOf(said)).toMatch(new RegExp(`^This changed since the question, so nothing was sent\\. The sum is the same, but the terms are not\\.\nSend 2\\.00 USDC out of the bot's wallet\\?\nTo: ${other}\n`));
    expect(wordsOf(await writes(first.ask))).toContain(`so nothing was sent. The sum is the same, but the terms are not.\nSend 2.00 USDC out of the bot's wallet?\nTo: ${other}\n`);
    expect([await gone(), await theirs()]).toEqual([0n, 0n]);
    expect(await taps(next.ask, next.mark)).toMatchObject({ ok: true, data: { state: "done" } });
    expect([await gone(), await theirs()]).toEqual([0n, 2_000_000n]);
  });

  it("another conversation", async () => {
    const { to, send, writes, gone } = await answers(), { ask } = await send(to);
    expect(wordsOf(await writes(ask, "chat-2"))).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\.\nSend 2\.00 USDC/);
    expect(await gone()).toBe(0n);
  });

  it("a run of a routine", async () => {
    const { to, tool, send, writes, gone } = await answers(), { ask } = await send(to);
    for (const cards of ["shown", "tapped"] as const) {
      await tool("market_status", { routine: true }, "run-1");
      expect(await tool("market_answer", { ask, answer: "show" }, "run-1", { cards })).toMatchObject({ ok: true, data: { state: "asked" } });
      // Longer than a person needs, and the run is not over yet.
      await world.sleep(10_000);
      expect(await tool("market_answer", { ask, answer: "yes" }, "run-1", { cards })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^This is a run of a routine, so nobody is here to say yes\. Nothing was sent\./) });
    }
    expect(await gone()).toBe(0n);
    expect(wordsOf(await writes(ask))).toMatch(/^2\.00 USDC went out to /);
  });
});
