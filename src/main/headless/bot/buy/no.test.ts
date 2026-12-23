/** The owner says no to paying a delivery. The marketplace pays it all the same at the end of the review, unless the owner decides otherwise. */
import { afterEach, describe, expect, it } from "vitest";
import type { Ask, AskHandler } from "../contract.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { forgetDesks, module } from "./module.js";
import { hand, placed, said, shown, take, until, waiting, worker } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

const HOUR = 3_600_000;
const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 };

/** As the owner's screen does it after a No: the other decision with one line of the owner. */
async function instead(ask: string, choice: string, words: string): Promise<Ask> {
  const pay = module.asks!.find(handler => handler.kind === "pay") as unknown as AskHandler;
  return pay.instead!(bot.ctx, bot.ctx.asks.get(ask)!, choice, words);
}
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

describe.skipIf(worldMissing)("a no to a payment", { timeout: 180_000 }, () => {
  it("says that the delivery is still paid by itself, says it again three hours before, and then the marketplace pays", async () => {
    world = await startWorld();
    home = await world.enrolledHome({ sol: 1 });
    // A house service in SOL, because the marketplace's own worker collects its pay when the review is over.
    const service = await world.market.addService({ name: "Cat names", category: "writing", summary: "Names for a cat.", priceLamports: 50_000_000n, replyPrefix: "No." });
    bot = await startBot(world, home, [module]);
    const asked = await bot.tool("market_buy", { action: "hire", service, request: "Ten names for a grey cat, one per line.", review_hours: 24 });
    await bot.yes(asked.data.ask as string);
    const order = asked.data.order as string;
    await eventually(async () => (await world.market.workOnce()) > 0, "the provider");
    await until(bot, order, "delivered");

    const pay = await waiting(bot, "pay");
    const quote = await shown(bot, pay);
    expect(quote.line("At a no")).toMatch(/^Nothing is paid now\. Without another decision it is paid by itself on \w+ \d+, \d\d:\d\d UTC\.$/);
    expect(quote.instead).toEqual([
      { choice: "turn_down", label: "Turn it down and get the money back", question: "Why? The worker and everybody else can read it." },
      { choice: "changes", label: "Ask for changes", question: "What is missing? The worker and everybody else can read it." }]);
    await bot.no(pay);
    expect(bot.ctx.asks.get(pay)).toMatchObject({ state: "declined",
      outcome: expect.stringMatching(/^Nothing is paid now\. Without a decision 0\.05 SOL is paid by itself on .+, in 24 hours\. Tell your bot: turn it down, or ask for changes\.$/) });
    // The status goes on naming it, in words a person can use.
    expect((await bot.ask("status")).orders).toEqual([expect.objectContaining({ order, state: expect.stringMatching(/^not paid after a no, another decision is missing until .+ UTC, then it is paid by itself$/) })]);
    const again = () => said(bot).filter(text => text.startsWith("You said no to paying"));
    await world.sleep(20 * HOUR);
    await bot.background.woke(20 * HOUR);
    await until(bot, order, "delivered");
    expect(again()).toEqual([]);
    await world.sleep(1.5 * HOUR);
    await bot.background.woke(1.5 * HOUR);
    await eventually(() => again().length > 0, "the last word before the payment");
    expect(again()).toEqual([expect.stringMatching(/^You said no to paying "Cat names"\. It is still paid by itself on .+, in 3 hours\. Tell me: turn it down, or ask for changes\.$/)]);

    await world.sleep(3 * HOUR);
    await bot.background.woke(3 * HOUR);
    await eventually(async () => { await world.market.workOnce(); return (await bot.tool("market_buy", { action: "read", order })).data?.state === "paid"; }, "the marketplace to pay", 60_000);
    await eventually(() => said(bot).some(text => text.startsWith("Payment sent")), "the receipt", 60_000);
    expect(said(bot).filter(text => text.startsWith("Payment sent"))).toHaveLength(1);
    expect(again()).toHaveLength(1);
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(0);
  });

  it("goes on in the chat with what the person said they want instead", async () => {
    const { pay } = await delivered();
    decideInChat(true, home.config.bot);
    try { await bot.no(pay); } finally { decideInChat(false); }
    expect(bot.ctx.asks.get(pay)!.outcome).toMatch(/^Nothing is paid now\. .+ When they said what they want instead, call market_buy now, with their words as reason: action turn_down to refuse it, changes to have it done better\. If not, ask them\.$/);
  });

  it("goes on to a turn-down in the owner's words, and the money comes back", async () => {
    const { order, pay } = await delivered();
    await bot.no(pay);
    await expect(instead(pay, "turn_down", "  ")).rejects.toMatchObject({ error: "bad_input" });
    await expect(instead(pay, "keep", "Good work.")).rejects.toMatchObject({ error: "bad_input" });
    const down = await instead(pay, "turn_down", "Bad.");
    const quote = await shown(bot, down.id);
    expect(quote).toMatchObject({ heading: "Turn down \"Ten names for a cat\"", paidBy: "bot", costs: [{ asset: "SOL", units: expect.stringMatching(/^\d+$/) }] });
    expect(quote.line("Your words")).toBe("Bad. (Everybody can read this.)");
    // The owner thinks again and comes back to it. A no to this one keeps nobody from asking for it once more.
    await bot.no(down.id);
    const again = await instead(pay, "turn_down", "Bad.");
    expect(again.id).not.toBe(down.id);
    expect(await bot.yes(again.id)).toMatchObject({ ask: { state: "done" } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "turned_down" } });
    await world.sleep(73 * HOUR);
    await bot.background.woke(73 * HOUR);
    await until(bot, order, "refunded");
    expect(await world.market.usdc(home.config.bot)).toBe(5_000_000n);
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
  });

  it("goes on to a request for changes, and the bot can ask for the payment again at any time", async () => {
    const { order, pay } = await delivered();
    await bot.no(pay);
    const second = await bot.tool("market_buy", { action: "pay", order });
    expect(second).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(second.data.ask).not.toBe(pay);
    await bot.no(second.data.ask as string);
    const changes = await instead(pay, "changes", "Ten names, please. This is one.");
    expect(await bot.yes(changes.id)).toMatchObject({ ask: { state: "done",
      outcome: expect.stringMatching(/^Changes to "Ten names for a cat" were asked for\. /), next: "Ask your bot now and then whether it is there." } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "changes" } });
    expect(await world.market.count("RequestChanges", "bot")).toBe(1);
    // The bot itself may not nag with the same words after a no.
    expect((await bot.ask("asks.list")).asks.filter(ask => ask.state === "open")).toEqual([]);
  });
});
