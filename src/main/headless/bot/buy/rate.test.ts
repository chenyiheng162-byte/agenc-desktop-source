/** Stars for work that was paid: at once for a service, and with the person's words, after one question, for a posted job. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { answers, eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import type { Ask } from "../contract.js";
import { decideInChat } from "../words.js";
import { deskOf, module } from "./module.js";
import { rateAsk, type RateAsk } from "./rate.js";
import { hand, shown, take, until, waiting, worker } from "./testing.js";

describe.skipIf(worldMissing)("stars for paid work", { timeout: 240_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  const given = () => world.market.count("RateHire", "bot"), closed = () => world.market.count("CloseTask", "bot");

  /** Three boat names from a service that takes one order at a time, delivered. */
  async function hired(price: { sol: number } | { usdc: string } = { sol: 0.02 }) {
    world = await startWorld();
    const seller = await world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") });
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", ...price });
    const chat = await newBot(world, { sol: 0.3, usdc: 5 });
    const { data } = await chat.talk("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", ...("sol" in price ? { max_sol: "0.02" } : { max_usdc: "2" }) }), order = data.order as string;
    await chat.yes(data.ask);
    await eventually(() => chat.bot.ctx.asks.list("open").some(ask => ask.kind === "pay"), "the delivery", 90_000);
    const call = (action: string, more: object = {}) => chat.talk("market_buy", { action, order, ...more });
    return { ...chat, seller, service, order, call,
      async pay() { const paid = await chat.yes((await call("read")).data.ask); expect(paid).toMatchObject({ ok: true, data: { state: "done" } }); return paid; },
      async record() { const { services } = await seller.owner.call("market.find", { query: service }); const { rating, ratingCount } = services.find(row => row.listing === service)!; return [rating, ratingCount]; } };
  }

  it("go out at once when the person names them, once, and the place of the service is free after them", async () => {
    const { call, pay, record, bot } = await hired();
    // Nobody is asked for a rating.
    expect(wordsOf(await pay())).not.toMatch(/star|rat(?:e|ing)\b/);
    const before = await world.market.balance(bot.home.config.bot);
    const rated = await call("rate", { stars: 5 });
    expect(rated).toMatchObject({ ok: true, data: { state: "done" } });
    const cost = before - await world.market.balance(bot.home.config.bot);
    expect(wordsOf(rated)).toMatch(/^"Three boat names" has 5 stars from you now, for everybody to see\. That cost 0\.00\d+ SOL for the network\.$/);
    // The deposit of the order can be back by then.
    expect(cost > 0n || await closed() === 1).toBe(true);
    expect(await given()).toBe(1);
    expect(bot.ctx.asks.list("open")).toEqual([]);
    await eventually(async () => await closed() === 1, "the place of the service");
    expect(await record()).toEqual([5, 1]);
    // The same once more is no fault, and another number is one.
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: true, text: "\"Three boat names\" has 5 stars from you already. They stay." });
    expect(await call("rate", { stars: 1 })).toMatchObject({ ok: false, error: "gone", message: "\"Three boat names\" has 5 stars from you already. They stay." });
    expect(await given()).toBe(1);
  });

  it("stand alone for a service: what the person said beside them is not published, and they hear so", async () => {
    const { call, pay } = await hired();
    await pay();
    const rated = await call("rate", { stars: 2, words: "It was late." });
    expect(wordsOf(rated)).toMatch(/^"Three boat names" has 2 stars from you now, for everybody to see\. That cost 0\.00\d+ SOL for the network\. A service gets stars alone, so the words were not published\.$/);
    expect(await world.market.reviews()).toEqual([]);
  });

  it("are possible after a payment that came by itself", async () => {
    const { call, talk } = await hired();
    await world.sleep(25 * 3_600_000);
    await talk("market_status");
    await eventually(async () => (await call("read")).data.state === "paid", "the payment", 60_000);
    expect(await call("rate", { stars: 2 })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await given()).toBe(1);
  });

  it("are refused in one sentence before the payment, after the end, and for the work of others", async () => {
    const { call, pay, talk } = await hired();
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: false, error: "bad_input", message: "\"Three boat names\" is not paid yet, and only paid work can be rated." });
    expect(await talk("market_buy", { action: "rate", order: "order-00000000", stars: 5 })).toMatchObject({ ok: false, error: "gone", message: "There is no order with that name. Use action list to see them." });
    expect(await talk("market_buy", { action: "rate", order: "job-3f9a1c2b", stars: 5 })).toMatchObject({ ok: false, error: "bad_input", message: "This bot did that job itself, and only its buyer can rate it." });
    await pay();
    expect(await call("rate")).toMatchObject({ ok: false, error: "bad_input", message: "Say how many stars, 1 to 5, as the person named them." });
    // Nobody said a word, so the place of the service is free again before this computer sleeps.
    await world.sleep(46_000);
    await eventually(async () => await closed() === 1, "the place of the service");
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: false, error: "gone", message: "\"Three boat names\" takes no stars any more. They count only within a minute after the payment, then the order is closed." });
    expect(await given()).toBe(0);
  });

  it("are not taken by the marketplace for a price in USDC, which costs nobody a cent and no place", async () => {
    const { call, pay, bot } = await hired({ usdc: "2.00" });
    await pay();
    await eventually(async () => await closed() === 1, "the place of the service");
    const before = await world.market.balance(bot.home.config.bot);
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: false, error: "bad_input", message: "\"Three boat names\" was paid in USDC, and the marketplace takes stars only for services paid in SOL." });
    expect(await world.market.balance(bot.home.config.bot)).toBe(before);
  });

  it("are looked up when their answer got lost, and never given twice", async () => {
    const { call, pay, bot, record } = await hired();
    await pay();
    // The network is gone in the moment the stars land.
    await world.market.cutOnSend();
    expect((await call("rate", { stars: 4 })).data.state).toBe("unknown");
    await world.market.cut(false);
    await eventually(() => bot.ctx.asks.list("done").some(ask => ask.kind === "rate"), "the end of the stars", 60_000);
    expect(await call("rate", { stars: 4 })).toMatchObject({ ok: true, text: "\"Three boat names\" has 4 stars from you already. They stay." });
    expect(await given()).toBe(1);
    expect(await record()).toEqual([4, 1]);
  });

  it("wait for the person in a run of a routine, and say so when the wallet cannot pay the network", async () => {
    const { bot, call, pay, order } = await hired();
    await pay();
    await world.market.setBalance(bot.home.config.bot, 1_000_000n);
    // The wallet service keeps a balance for a few seconds.
    await bot.ctx.reader.call("overview", { fresh: true });
    expect(await call("rate", { stars: 5 })).toMatchObject({ ok: false, error: "low_money", message: expect.stringMatching(/^We estimate the bot needs 0\.00\d+ SOL more\. Nothing was sent\./) });
    expect(bot.ctx.asks.list("open")).toEqual([]);
    await world.market.setBalance(bot.home.config.bot, 200_000_000n);
    await bot.tool("market_status", { routine: true }, "run-1");
    const asked = await bot.tool("market_buy", { action: "rate", order, stars: 5 }, "run-1");
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(await given()).toBe(0);
  });

  /** A haiku that somebody wrote for a posted job, and the bot paid. */
  async function posted(paid = true) {
    world = await startWorld();
    const other = await world.party("worker", { sol: 1, usdc: 5 }).then(worker);
    const chat = await newBot(world, { sol: 0.3, usdc: 5 });
    const { data } = await chat.talk("market_buy", { action: "post", title: "Haiku about snow", request: "Write a haiku about snow.", reward_usdc: "2.00" }), order = data.order as string;
    const task = (await chat.yes(data.ask), await eventually(async () => (await chat.talk("market_buy", { action: "read", order })).data.task as string | undefined, "the job"));
    await take(other, task);
    await hand(other, task, "White on white on white.");
    await eventually(() => chat.bot.ctx.asks.list("open").some(ask => ask.kind === "pay"), "the delivery", 90_000);
    const call = (action: string, more: object = {}) => chat.talk("market_buy", { action, order, ...more });
    if (paid) expect(await chat.yes((await call("read")).data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    return { ...chat, order, task, call, other };
  }

  it("need a few words for a posted job, and those come back as one question before anybody can read them", async () => {
    const { call, yes, no, task } = await posted();
    const alone = await call("rate", { stars: 2 });
    expect(alone).toMatchObject({ ok: false, error: "bad_input", again: "now" });
    expect(wordsOf(alone)).toBe("A posted job takes stars only together with a few words, and both are public. Write one short sentence from what the person said and call this again with words. It comes back as a question, so nothing is published before their yes.");
    const asked = await call("rate", { stars: 2, words: "It was  late.\n" });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked", figures: { what: "Publish this about \"Haiku about snow\"", Stars: "2 of 5", Words: "\"It was late.\"" } } });
    expect(wordsOf(asked)).toMatch(/^Publish this about "Haiku about snow"\?\nStars: 2 of 5\nWords: "It was late\."\nPublic: anybody can read it, and it stays\nTogether: nothing\nPut this to the person now as one question that yes or no answers, one or two short sentences\. It says the stars and the words exactly as they stand here, and that anybody can read them for good, amounts exactly\. /);
    expect(await world.market.reviews()).toEqual([]);
    expect(await no(asked.data.ask)).toMatchObject({ ok: true, data: { state: "declined" }, text: "Nothing was published." });
    expect(await world.market.reviews()).toEqual([]);
    // Other words are another question.
    const again = await call("rate", { stars: 3, words: "Good, but late." });
    const done = await yes(again.data.ask);
    expect(done).toMatchObject({ ok: true, data: { state: "done" }, text: `The review of "Haiku about snow" is public now: 3 stars, "Good, but late." It stands at https://agenc.ag/tasks/${task}` });
    expect((await world.market.reviews()).map(({ review }) => [review.task, review.stars, review.text])).toEqual([[task, 3, "Good, but late."]]);
    expect(await call("rate", { stars: 3, words: "Good, but late." })).toMatchObject({ ok: true, text: "\"Haiku about snow\" has 3 stars from you already. They stay." });
    expect(await given()).toBe(0);
  });

  it("for a posted job have all the time in the world, and go out once more when the site did not answer", async () => {
    const { call, yes, bot } = await posted();
    await world.sleep(3 * 86_400_000);
    await bot.background.woke(3 * 86_400_000);
    const asked = await call("rate", { stars: 5, words: "Lovely." });
    await world.market.siteAway(100);
    const failed = await yes(asked.data.ask);
    expect(failed).toMatchObject({ ok: false, error: "failed", message: "agenc.ag did not answer, so the review may not stand there yet. When the person still wants it, call this again with the same stars and words: nothing is published twice." });
    // From here on it fails once. Nobody hears of that.
    await world.market.siteAway(1);
    // What was signed then can be public by now. There is one for each job, so other words come too late.
    const other = await call("rate", { stars: 1, words: "Awful." });
    expect(await yes(other.data.ask)).toMatchObject({ ok: false, message: "Nothing was published. Other words for this job are signed already and may stand there. Only the same stars and words as before can be sent again." });
    const again = await call("rate", { stars: 5, words: "Lovely." });
    expect(await yes(again.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect((await world.market.reviews()).map(({ review }) => review.text)).toEqual(["Lovely."]);
    // This computer stopped before it wrote that down: the wallet knows.
    const desk = deskOf(bot.ctx), ask = bot.ctx.asks.get(again.data.ask)!, before = desk.order((ask.data as { order: string }).order);
    delete before.rated;
    desk.book.save(before);
    expect(await rateAsk(deskOf).settle!(bot.ctx, ask as Ask<RateAsk>)).toMatchObject({ state: "done", outcome: expect.stringContaining("is public now: 5 stars, \"Lovely.\"") });
    expect(desk.order(before.id).rated).toBe(5);
  });

  it("wait for the yes on the AgenC screen where the wallet has a passphrase", async () => {
    world = await startWorld();
    const [home, seller] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", sol: 0.02 });
    const bot = await startBot(world, home, [module]);
    const { data } = await bot.tool("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_sol: "0.02" }), order = data.order as string;
    await bot.yes(data.ask);
    await until(bot, order, "delivered");
    await bot.yes(await waiting(bot, "pay"));
    const asked = await bot.tool("market_buy", { action: "rate", order, stars: 5 });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(wordsOf(asked)).toContain("It waits for a yes on the AgenC screen");
    const quote = await shown(bot, asked.data.ask);
    expect(quote).toMatchObject({ heading: "Give \"Three boat names\" 5 stars", paidBy: "bot", costs: [{ asset: "SOL" }] });
    expect(quote.line("Public")).toBe("Everybody can see it, and it stays.");
    expect(await given()).toBe(0);
    expect(await bot.yes(asked.data.ask)).toMatchObject({ ask: { state: "done" } });
    expect(await given()).toBe(1);
  });
});
