/**
 * The same journeys with everything that goes wrong on the way: no network, a lost answer, a lost send, a sleep, limits
 * that end, a call delivered twice, kill -9 of each part. "Once" is counted on the chain.
 */
import { afterEach, describe, expect, it } from "vitest";
import { stepsOpen } from "../package/background.js";
import { readFileSync } from "node:fs";
import { killProcesses, openChat, runBot, startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { answers, eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { forgetDesks, module } from "./module.js";
import { buyLimits, hand, placed, said, take, until, waiting, worker } from "./testing.js";
import { firstLine } from "../testing/words.js";

let world: World, home: BotHome, other: Party, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); killProcesses(); await world?.close(); }, 40_000);

const HOUR = 3_600_000;
const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 48, review_hours: 24 };
const posts = () => world.market.count("CreateTaskHumanless", "bot");
const hires = () => world.market.count("HireFromListingHumanless", "bot");
const noOpenStep = () => eventually(() => !stepsOpen(readFileSync(home.paths.events, "utf8"), world.now()), "the end of every step", 60_000);

async function open({ limits = false, withWorker = false, payAlone = false, orders = 5, sol = 1, usdc = 8 } = {}): Promise<void> {
  world = await startWorld();
  [home, other] = await Promise.all([world.enrolledHome({ sol, usdc }), withWorker ? world.party("worker", { sol: 1, usdc: 5 }).then(worker) : Promise.resolve(undefined as never)]);
  bot = await startBot(world, home, [module]);
  if (limits) await bot.ask("limits.set", { limits: buyLimits(world.now(), { payAlone, orders }), secret: home.secret });
}
/** Waits until the newest order stands where it should, without anybody asking for it again. */
const reaches = (state: string) => eventually(async () => {
  const { data } = await bot.tool("market_buy", { action: "list" });
  return data?.orders?.[0]?.state === state && data.orders[0].order as string;
}, `the order to be ${state}`, 90_000);

type Row = { order: string; state: string };
const listed = async (tool: RunningBot["tool"] = bot.tool): Promise<Row[]> => (await tool("market_buy", { action: "list" })).data?.orders ?? [];
/**
 * An order cut off in its middle ends in one of two ways: it is on the marketplace, or it never got there and nobody paid.
 * The wallet service looks for it for two and a half minutes before it says so.
 */
const ends = (count: number, tool?: RunningBot["tool"]) => eventually(async () => {
  const all = await listed(tool);
  return all.length === count && all.every(row => row.state !== "sending") && all;
}, "the end of the order", 200_000);

describe.skipIf(worldMissing)("an order when something goes wrong", { timeout: 300_000 }, () => {
  it("waits without a network and goes out once when it is back", async () => {
    await open({ limits: true });
    await world.market.cut(true);
    const asked = await bot.tool("market_buy", NAMES);
    expect(asked).toMatchObject({ ok: false, again: "later" });
    expect(["busy", "unknown_outcome"]).toContain(asked.ok ? "" : asked.error);
    // The bot is told not to repeat it. When it does all the same, it is the same order.
    expect((await bot.tool("market_buy", NAMES, "chat-2")).data?.order).toBe(asked.data.order);
    expect(await posts()).toBe(0);
    await world.market.cut(false);
    expect(await reaches("placed")).toBe(asked.data.order);
    await noOpenStep();
    expect(await posts()).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(6_000_000n);
  });

  it("is found again when the answer of the marketplace is lost, and goes out once", async () => {
    await open({ limits: true });
    await world.market.loseAnswers(1);
    await bot.tool("market_buy", NAMES);
    await reaches("placed");
    await noOpenStep();
    expect(await posts()).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(6_000_000n);
  });

  it("says once that it never arrived when its transaction got lost, and can be ordered again", async () => {
    await open({ limits: true });
    await world.market.dropSends(1);
    const first = await bot.tool("market_buy", NAMES);
    expect(first).toMatchObject({ ok: true, data: { state: "sending" } });
    // Whether it arrived is certain only when it cannot arrive any more.
    expect((await bot.tool("market_buy", NAMES)).data.order).toBe(first.data.order);
    await world.sleep(200_000);
    await bot.background.woke(200_000);
    const lost = () => said(bot).filter(text => text.includes("was not placed"));
    await eventually(() => lost().length > 0, "the word that it never arrived", 60_000);
    expect(lost()).toEqual(["\"Ten names for a cat\" was not placed. The request did not reach the marketplace. Nothing was spent. Order it again if it is still wanted."]);
    await noOpenStep();
    expect(await posts()).toBe(0);
    expect(await world.market.usdc(home.config.bot)).toBe(8_000_000n);
    const again = await bot.tool("market_buy", NAMES);
    expect(again.data.order).not.toBe(first.data.order);
    expect(again).toMatchObject({ ok: true, data: { state: "placed" } });
    expect(await posts()).toBe(1);
  });

  it("goes out once over a sleep of three hours in the middle", async () => {
    await open({ limits: true });
    const placing = bot.tool("market_buy", NAMES).catch((error: unknown) => error);
    await eventually(() => /"state":"begun"/.test(readFileSync(home.paths.events, "utf8")), "the step");
    await world.sleep(3 * HOUR);
    await bot.background.woke(3 * HOUR);
    await placing;
    const [first] = await ends(1);
    await noOpenStep();
    if (first!.state === "failed") {
      // It fell asleep before anything left the wallet.
      expect([await posts(), await world.market.usdc(home.config.bot)]).toEqual([0, 8_000_000n]);
      expect((await bot.tool("market_buy", NAMES)).data.order).not.toBe(first!.order);
    }
    await reaches("placed");
    await noOpenStep();
    expect(await posts()).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(6_000_000n);
  });

  it("is one order when the same call or the same wish comes twice at once", async () => {
    await open({ limits: true });
    const call = { name: "market_buy", args: NAMES, session: "chat-1", call: "call_0" };
    const twice = await Promise.all([bot.ask("tool.call", call), bot.ask("tool.call", call), bot.ask("tool.call", { ...call, session: "chat-2" })]);
    expect(new Set(twice.map(answer => answer.data?.order)).size).toBe(1);
    await reaches("placed");
    expect(await posts()).toBe(1);
    // The very same thing a second time only under a name of its own.
    const second = await bot.tool("market_buy", { ...NAMES, operation_id: "6f1b2c3d-0000-4000-8000-000000000001" });
    expect(second.data.order).not.toBe(twice[0]!.data!.order);
    expect(await bot.tool("market_buy", { ...NAMES, reward_usdc: "3.00", operation_id: "6f1b2c3d-0000-4000-8000-000000000001" })).toMatchObject({ ok: false, error: "bad_input" });
    expect(await posts()).toBe(2);
  });

  it("asks the owner for what comes after the last order inside the limits", async () => {
    await open({ limits: true, orders: 1 });
    const [first, second] = await Promise.all([bot.tool("market_buy", NAMES), bot.tool("market_buy", { ...NAMES, title: "Ten names for a dog" })]);
    expect([first.data.state, second.data.state].sort()).toEqual(["asked", "placed"]);
    expect(await posts()).toBe(1);
    // The first order paid for the record the marketplace keeps of a buyer. So the figures of the second one moved, nothing
    // goes out for the old ones, and the yes to the new ones works.
    const ask = await waiting(bot, "post");
    const old = await bot.ask("asks.quote", { id: ask });
    const given = await bot.yes(ask);
    if (given.changed) {
      expect(await posts()).toBe(1);
      expect(given.quote!.quoteId).not.toBe(old.quote!.quoteId);
      expect(await bot.yes(ask)).toMatchObject({ changed: false, ask: { state: "done" } });
    }
    expect(await posts()).toBe(2);
  });

  it("is paid once by the bot alone when the answer to the payment is lost, and told once, as final only when it is", async () => {
    await open({ limits: true, withWorker: true, payAlone: true });
    const { order, task } = await placed(bot, NAMES);
    await take(other, task);
    await hand(other, task, "Smoke\nAsh");
    await until(bot, order, "delivered");
    await world.market.finalize(false);
    await world.market.loseAnswers(1);
    await bot.tool("market_buy", { action: "pay", order });
    await until(bot, order, "paid");
    await noOpenStep();
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    await bot.background.tick();
    // Whoever hears of it before that gets the receipt of a confirmed payment, and nothing more later.
    const told = () => said(bot).filter(text => text.startsWith("Payment sent")), early = told();
    for (const text of early) expect(text).toMatch(/^Payment sent: 2\.00 USDC for "Ten names for a cat"\.\nReceipt for "Ten names for a cat"\n[^]*\nStatus: confirmed on Solana\n/);
    await world.market.finalize(true);
    await eventually(() => bot.ctx.events.last("spent").length, "the final payment", 60_000);
    expect(told()).toHaveLength(1);
    if (!early.length) expect(firstLine(told()[0]!)).toBe("Payment sent: 2.00 USDC for \"Ten names for a cat\". It is final.");
  });

  it("is hired once when the wallet service dies or the answer is lost, in USDC", async () => {
    world = await startWorld();
    const [mine, seller] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
    home = mine;
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", usdc: "2.00" });
    const other = await seller.offer({ name: "Three ship names", summary: "Three names for your ship.", usdc: "2.00" });
    bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
    const hire = (from: string, request: string) => bot.tool("market_buy", { action: "hire", service: from, request, max_usdc: "2.00" }).catch((error: unknown) => error);
    await world.market.loseAnswers(1);
    await hire(service, "Names for a small blue sailing boat.");
    await eventually(async () => (await bot.tool("market_buy", { action: "list" })).data?.orders?.every((row: { state: string }) => row.state !== "sending"), "the first hire", 90_000);
    const killed = hire(other, "Names for a big red fishing boat.");
    await eventually(() => (readFileSync(home.paths.events, "utf8").match(/"what":"hire","state":"begun"/g) ?? []).length === 2, "the second step");
    await world.killWallet(home.paths);
    await killed;
    if ((await ends(2)).some(row => row.state === "failed")) {
      // It died before anything left the wallet.
      expect([await hires(), await world.market.usdc(home.config.bot)]).toEqual([1, 6_000_000n]);
      await hire(other, "Names for a big red fishing boat.");
      await ends(3);
    }
    await noOpenStep();
    expect(await hires()).toBe(2);
    const { jobs } = await bot.ctx.wallet.call("jobs.list", { agentId: home.config.agentId, limit: 50 });
    expect(new Set(jobs.filter(job => job.task && job.status !== "failed").map(job => job.task)).size).toBe(2);
    expect(await world.market.usdc(home.config.bot)).toBe(4_000_000n);
  });
});

describe.skipIf(worldMissing)("an order when a whole part is killed", { timeout: 300_000 }, () => {
  it("is found again after kill -9 of the background part and of the connector, and is on the marketplace once", async () => {
    world = await startWorld();
    home = await world.enrolledHome({ sol: 1, usdc: 8 });
    const run = await runBot(world, home);
    await run.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    const chat = await openChat(world, home);
    const lost = chat.tool("market_buy", NAMES).catch((error: unknown) => error);
    await eventually(() => /"state":"begun"/.test(readFileSync(home.paths.events, "utf8")), "the step");
    await run.kill();
    await lost;
    await chat.kill();
    // The next message starts everything anew. Nobody orders it again.
    const next = await openChat(world, home);
    const [first] = await ends(1, next.tool);
    if (first!.state === "failed") {
      // They died before anything left the wallet.
      expect([await posts(), await world.market.usdc(home.config.bot)]).toEqual([0, 8_000_000n]);
      await next.tool("market_buy", NAMES);
    }
    const order = await eventually(async () => {
      const [newest] = await listed(next.tool);
      return newest?.state === "placed" && newest.order;
    }, "the order", 90_000);
    expect(order).toMatch(/^order-/);
    expect((await next.tool("market_buy", NAMES)).data.order).toBe(order);
    await noOpenStep();
    expect(await posts()).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(6_000_000n);
    await next.close();
    await (await runBot(world, home)).stop();
  });
});
