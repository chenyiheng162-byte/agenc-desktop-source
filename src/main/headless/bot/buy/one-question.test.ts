import { vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
/**
 * One delivery is one question, and the last wish counts. "Send it back, it is bad" must never end in a payment because an
 * older request to pay was still on the screen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Ask, AskHandler, Quote } from "../contract.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { forgetDesks, module } from "./module.js";
import { hand, placed, said, shown, take, until, waiting, worker } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

const HOUR = 3_600_000;
const line = (quote: Quote | null, label: string) => quote?.lines.find(entry => entry.label === label)?.value;
const open = async () => (await bot.ask("asks.list")).asks.filter(ask => ask.state === "open");
/** The other decision from the same page, as the owner's screen asks for it. */
async function instead(ask: string, choice: string, words = ""): Promise<Ask> {
  const seen = bot.ctx.asks.get(ask)!;
  return (module.asks!.find(handler => handler.kind === seen.kind) as unknown as AskHandler).instead!(bot.ctx, seen, choice, words);
}

describe.skipIf(worldMissing).each([["USDC", { reward_usdc: "2.00" }, "2.00 USDC"], ["SOL", { reward_sol: "0.05" }, "0.05 SOL"]] as const)("one question for one delivery, paid in %s", { timeout: 180_000 }, (_, reward, price) => {
  const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", ...reward, deliver_hours: 24, review_hours: 24 };
  /** A bad delivery with the request to pay that opens by itself. */
  async function delivered(): Promise<{ order: string; pay: string }> {
    world = await startWorld();
    let other: Party;
    [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    bot = await startBot(world, home, [module]);
    const { order, task } = await placed(bot, NAMES);
    await take(other, task);
    await hand(other, task, "No.");
    await until(bot, order, "delivered");
    return { order, pay: await waiting(bot, "pay") };
  }

  it("keeps the same order open after a retryable read inside approval and settles once", async () => {
    const { order, pay } = await delivered();
    const seen = await shown(bot, pay);
    const reader = bot.ctx.reader;
    const read = reader.call.bind(reader);
    let interrupted = false;
    const spy = vi.spyOn(reader, "call").mockImplementation((method, params) => {
      if (!interrupted && method === "jobs.reviewRecord" && bot.ctx.asks.get(pay)?.state === "approved") {
        interrupted = true;
        throw new WalletClientError("NOT_AVAILABLE", "The current delivery could not be verified. Retry before the review deadline.", true);
      }
      return read(method, params);
    });
    try {
      await expect(bot.ask("asks.approve", { id: pay, quoteId: seen.quoteId, secret: home.secret })).rejects.toMatchObject({ error: "busy" });
    } finally { spy.mockRestore(); }
    expect(interrupted).toBe(true);
    expect((await open()).map(ask => ask.id)).toEqual([pay]);
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
    expect(await bot.yes(pay)).toMatchObject({ ask: { state: "done" } });
    expect((await until(bot, order, "paid")).data.order).toBe(order);
    expect(await world.market.count("AcceptTaskResult")).toBe(1);
    expect(await open()).toEqual([]);
  });

  it("uses only the order for read and pay when a service is also present", async () => {
    const { order, pay } = await delivered();
    const service = home.config.owner;
    const second = await bot.tool("market_buy", { ...NAMES, title: "Another public job", request: "Send me one line about the night sky." });
    expect(second).toMatchObject({ok:true,data:{state:"asked"}});
    expect(second.data.order).not.toBe(order);
    const read = await bot.tool("market_buy", { action: "read", order, service });
    expect(read).toMatchObject({ok:true,data:{order,state:"delivered"}});
    const list = await bot.tool("market_buy", { action: "list", order, service });
    expect(list.ok).toBe(true);
    expect(list.data.orders).toHaveLength(2);
    expect(await bot.tool("market_buy", { action: "pay", service })).toMatchObject({ ok: false, error: "bad_input" });
    expect(await bot.tool("market_buy", { action: "pay", service, order })).toMatchObject({ok:true,data:{ask:pay}});
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
    expect(await bot.yes(pay)).toMatchObject({ ask: { state: "done" } });
    expect((await until(bot, order, "paid")).data.order).toBe(order);
    expect((await bot.tool("market_buy", { action: "read", order: second.data.order })).data.state).toBe("asked");
    expect(await world.market.count("AcceptTaskResult")).toBe(1);
  });

  it("the last wish takes the place of what waits, and what was replaced is never sent", async () => {
    const { order, pay } = await delivered();
    const down = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list." });
    expect(down).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(down.ok && down.text).toMatch(/^Turning down "Ten names for a cat" needs a yes\. It takes the place of the request to pay for it\. Without a decision /);
    expect(bot.ctx.asks.get(pay)).toMatchObject({ state: "replaced", outcome: "Another request took its place: Turn down \"Ten names for a cat\". Nothing was sent." });
    expect((await open()).map(ask => ask.id)).toEqual([down.data.ask]);
    // The bot thinks again, with other words, then for something else, then for the payment. Each time one question is left.
    const words = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word. Ten names were asked for." });
    expect(words.data.ask).not.toBe(down.data.ask);
    const changes = await bot.tool("market_buy", { action: "changes", order, reason: "Please send ten names." });
    expect(changes.ok && changes.text).toContain("It takes the place of the request to turn it down.");
    const again = await bot.tool("market_buy", { action: "pay", order });
    expect(again.ok && again.text).toContain("It takes the place of the request to ask for changes.");
    expect((await open()).map(ask => [ask.id, ask.kind])).toEqual([[again.data.ask, "pay"]]);
    // The same wish twice is the same question.
    expect((await bot.tool("market_buy", { action: "pay", order })).data.ask).toBe(again.data.ask);
    const last = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list." });
    expect(await bot.yes(last.data.ask as string)).toMatchObject({ ask: { state: "done" } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "turned_down" } });
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
    expect(await open()).toEqual([]);
  });

  it("leads from turning down to paying and back, and each page names the other two ways", async () => {
    const { order, pay } = await delivered();
    const ways = async (ask: string) => (await shown(bot, ask)).instead?.map(way => way.choice);
    expect(await ways(pay)).toEqual(["turn_down", "changes"]);
    const down = await instead(pay, "turn_down", "Bad.");
    expect(await ways(down.id)).toEqual(["pay", "changes"]);
    expect((await shown(bot, down.id)).line("Instead of")).toBe("the request to pay for it. Only the last wish counts.");
    const changes = await instead(down.id, "changes", "Ten names, please.");
    expect(await ways(changes.id)).toEqual(["pay", "turn_down"]);
    const back = await instead(changes.id, "pay");
    expect((await open()).map(ask => ask.id)).toEqual([back.id]);
    expect(await bot.yes(back.id)).toMatchObject({ ask: { state: "done", outcome: `"Ten names for a cat" is paid with ${price}.` } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "paid" } });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
  });

  it("sends nothing on a yes to the old page, and shows the new question with the reason", async () => {
    const { order, pay } = await delivered();
    const old = (await bot.ask("asks.quote", { id: pay })).quote!;
    const down = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list." });
    // The person was typing the passphrase under the request to pay.
    const answer = await bot.ask("asks.approve", { id: pay, quoteId: old.quoteId, secret: home.secret });
    expect(answer).toMatchObject({ changed: true, ask: { id: down.data.ask, kind: "turn_down", state: "open" }, quote: { heading: "Turn down \"Ten names for a cat\"" } });
    expect(line(answer.quote, "Instead of")).toBe("the request to pay for it. Only the last wish counts.");
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
    // A no to the old page is no no to a question that was not on the screen yet.
    expect(await bot.ask("asks.decline", { id: pay })).toBeDefined();
    expect((await open()).map(ask => ask.id)).toEqual([down.data.ask]);
    // The screen goes on under the name it knows: it shows the new question, and the yes to that one sends that one.
    const next = await bot.ask("asks.quote", { id: pay });
    expect(next).toMatchObject({ changed: true, quote: { heading: "Turn down \"Ten names for a cat\"" } });
    expect(await bot.ask("asks.approve", { id: pay, quoteId: next.quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { id: down.data.ask, state: "done" } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "turned_down" } });
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
  });

  it("ends the older of two questions a version before left behind", async () => {
    const { order, pay } = await delivered();
    const down = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list." });
    await bot.stop();
    forgetDesks();
    const file = JSON.parse(readFileSync(home.paths.asks, "utf8")) as { v: 1; asks: Ask[] };
    for (const ask of file.asks) if (ask.id === pay) Object.assign(ask, { state: "open", outcome: null });
    writeFileSync(home.paths.asks, JSON.stringify(file) + "\n");
    bot = await startBot(world, home, [module]);
    await eventually(async () => (await open()).length === 1, "one question");
    expect((await open()).map(ask => ask.id)).toEqual([down.data.ask]);
    expect(bot.ctx.asks.get(pay)).toMatchObject({ state: "replaced" });
    // Also the yes to the older one, from a page that was open over the restart, only leads to the newer.
    expect(await bot.ask("asks.approve", { id: pay, quoteId: "0".repeat(64), secret: home.secret })).toMatchObject({ changed: true, ask: { kind: "turn_down" } });
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
  });

  it("takes a replaced question for no answer: the reminder before the payment stays, and the bot can ask again", async () => {
    const { order } = await delivered();
    const down = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list." });
    expect(said(bot).some(text => /replaced|took its place/.test(text))).toBe(false);
    await world.sleep(21.5 * HOUR);
    await bot.background.woke(21.5 * HOUR);
    const reminders = () => said(bot).filter(text => text.includes("still waits for a decision"));
    await eventually(() => reminders().length > 0, "the reminder");
    expect(reminders()).toEqual([expect.stringMatching(new RegExp(`^"Ten names for a cat" still waits for a decision\\. Turning it down waits for your yes\\. Without a decision ${price.replace(".", "\\.")} is paid by itself on .+, in 3 hours\\.$`))]);
    expect(await bot.tool("market_buy", { action: "pay", order })).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(bot.ctx.asks.get(down.data.ask as string)).toMatchObject({ state: "replaced" });
  });
});
