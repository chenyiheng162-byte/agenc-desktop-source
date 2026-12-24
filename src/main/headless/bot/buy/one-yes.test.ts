/** A delivery and what it costs come in one answer. The person reads both and decides once, and nobody asks them again. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

describe.skipIf(worldMissing)("one yes for a delivery", { timeout: 240_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  /** A haiku was ordered, and it is there. */
  async function delivered(replyPrefix = "old pond / a frog jumps in") {
    world = await startWorld();
    const service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix });
    const chat = await newBot(world, { sol: 0.2 });
    const { data } = await chat.talk("market_buy", { action: "hire", service, request: "A haiku for a postcard.", max_sol: "0.05" }), order = data.order as string;
    await chat.yes(data.ask);
    await eventually(async () => { await world.market.workOnce(); return chat.bot.ctx.asks.list("open").some(ask => ask.kind === "pay"); }, "the delivery", 90_000);
    const call = (action: string, more: object = {}) => chat.talk("market_buy", { action, order, ...more });
    return { ...chat, order, call, paid: () => world.market.count("AcceptTaskResult", "bot") };
  }

  it("is enough, also when the bot brings it as a call to pay", async () => {
    const { talk, call, paid } = await delivered();
    const read = await call("read"), { ask } = read.data;
    expect(wordsOf(read)).toMatch(/^"Haiku Writer" was delivered\. Without a decision 0\.02 SOL is paid by itself on [^\n]+\.\nPay for "Haiku Writer"\?\nTogether: 0\.02 SOL\nShow the person the delivery now, all of it when it is short\. Under it put this one question: Shall I pay 0\.02 SOL for it, or what should be different\? /);
    expect(wordsOf(read)).toContain(`bring it with market_answer, ask ${ask}, answer yes, and do not ask once more. What should be different, such as shorter or in blue, is always about the delivery and never about your message: call market_buy with action changes `);
    expect(read.data).toMatchObject({ state: "asked", delivery: { text: expect.stringContaining("a frog jumps in"), part: 1, parts: 1 } });
    // The words of the worker stand there once.
    expect(JSON.stringify(read.data).split("a frog jumps in")).toHaveLength(2);
    // In the same breath nobody has read anything yet.
    const soon = await call("pay");
    expect(wordsOf(soon)).not.toContain("stands in this conversation already");
    expect(await talk("market_answer", { ask, answer: "yes" })).toMatchObject({ ok: false, error: "bad_input" });
    await world.sleep(6_000);
    const later = await call("pay");
    expect(later.data.ask).toBe(ask);
    expect(wordsOf(later)).toContain(`This question stands in this conversation already. If the person read it and said yes to it since then, bring that now with market_answer, ask ${ask}, answer yes, and do not ask again. If not: Put this to the person now `);
    expect(await paid()).toBe(0);
    expect(await talk("market_answer", { ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await paid()).toBe(1);
    expect((await call("read")).data).toMatchObject({ state: "paid", delivery: { text: expect.stringContaining("a frog jumps in") } });
  });

  it("asks the wallet service about the job once for what is shown, and once for what paying costs", async () => {
    const { bot, call, yes, paid } = await delivered(), { wallet } = bot.ctx, ask = wallet.call.bind(wallet), asked: string[] = [];
    wallet.call = ((method: string, ...rest: unknown[]) => { asked.push(method); return (ask as (...all: unknown[]) => Promise<unknown>)(method, ...rest); }) as typeof wallet.call;
    const read = await call("read");
    wallet.call = ask;
    expect(asked.filter(method => method === "jobs.get")).toHaveLength(2);
    expect(read.data).toMatchObject({ state: "asked", delivery: { text: expect.stringContaining("a frog jumps in") } });
    expect(await yes(read.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await paid()).toBe(1);
  });

  it("comes with the last part of a long one, and until then the bot reads on", async () => {
    const { call, yes, paid } = await delivered("old pond / a frog jumps in\n".repeat(600)), first = await call("read");
    expect(first.data).toMatchObject({ state: "delivered", delivery: { part: 1, parts: 2 } });
    expect(first.data.ask).toBeUndefined();
    expect(wordsOf(first)).toMatch(/ This is part 1 of 2\. Read on before you tell the person of it: the same call with part 2\. The question what it costs comes with the last part\.$/);
    const last = await call("read", { part: 2 });
    expect(last.data).toMatchObject({ state: "asked", delivery: { part: 2, parts: 2 } });
    expect(await yes(last.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await paid()).toBe(1);
  });

  it("is not asked for while the person wants something else, and a no asks for nothing by itself", async () => {
    const { call, no, bot, paid } = await delivered(), open = () => bot.ctx.asks.list("open").map(ask => ask.kind);
    const wish = await call("changes", { reason: "Please make it about snow." });
    expect(wish.data.state).toBe("asked");
    const read = await call("read");
    expect(read).toMatchObject({ ok: true, data: { state: "delivered", delivery: { text: expect.stringContaining("a frog jumps in") } } });
    expect(read.data.ask).toBeUndefined();
    expect(open()).toEqual(["changes"]);
    expect(await no(wish.data.ask)).toMatchObject({ data: { state: "declined" } });
    const again = await call("read");
    expect(again.data).toMatchObject({ state: "asked", figures: { what: "Pay for \"Haiku Writer\"" } });
    expect(await no(again.data.ask)).toMatchObject({ data: { state: "declined" } });
    expect(open()).toEqual([]);
    expect(await paid()).toBe(0);
  });

  it("comes with the next call where the marketplace takes long to say what it costs, and the delivery is there at once", async () => {
    const { bot, call, yes, paid } = await delivered(), { reader } = bot.ctx, ask = reader.call.bind(reader);
    // Only what a payment costs takes so long. The delivery itself is read as always.
    reader.call = ((method: string, ...rest: unknown[]) => (method === "jobs.reviewRecord" ? new Promise(resolve => setTimeout(resolve, 30_000)) : Promise.resolve())
      .then(() => (ask as (...all: unknown[]) => Promise<unknown>)(method, ...rest))) as typeof reader.call;
    const slow = await call("read");
    reader.call = ask;
    expect(slow, wordsOf(slow)).toMatchObject({ ok: true, data: { state: "delivered", delivery: { text: expect.stringContaining("a frog jumps in") } } });
    expect(slow.data.ask).toBeUndefined();
    expect(wordsOf(slow)).toMatch(/^Do not answer the person yet\. "Haiku Writer" was delivered\. .+ What paying costs takes longer to read: call market_buy with action pay and this order now, then show them the delivery together with the question that comes back\.$/s);
    const asked = await eventually(async () => { const now = await call("pay"); return now.data?.figures && now; }, "the question", 90_000);
    expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await paid()).toBe(1);
  });
});
