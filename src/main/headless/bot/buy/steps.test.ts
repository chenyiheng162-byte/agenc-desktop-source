/**
 * A step that signs is written before and after. "Update AgenC" and "Remove AgenC" wait for the end of every step, so
 * one that is cut off, wherever that happens, has to get its end later. And nothing goes out twice on the way there.
 */
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stepsOpen } from "../package/background.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { forgetDesks, module } from "./module.js";
import { buyLimits, hand, placed, said, take, until, waiting, worker } from "./testing.js";

let world: World, home: BotHome, other: Party, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 };
const events = () => readFileSync(home.paths.events, "utf8");
const steps = (what: string) => events().split("\n").filter(line => line.includes("\"step\"")).map(line => JSON.parse(line)).filter(step => step.what === what);
/** Nothing in the file waits any more, which is what an update looks at. */
const ended = () => eventually(() => !stepsOpen(events(), world.now()), "the end of every step", 60_000);

async function open(withWorker = true): Promise<void> {
  world = await startWorld();
  [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }), withWorker ? world.party("worker", { sol: 1, usdc: 5 }).then(worker) : Promise.resolve(undefined as never)]);
  bot = await startBot(world, home, [module]);
}
async function delivered(): Promise<string> {
  const { order, task } = await placed(bot, NAMES);
  await take(other, task);
  await hand(other, task, "Smoke\nAsh");
  await until(bot, order, "delivered");
  await ended();
  return order;
}
/** Begins something and kills the wallet service in the same moment the step is written down. */
async function cutOff(what: string, begin: () => Promise<unknown>): Promise<void> {
  const before = steps(what).length;
  const under = begin().catch((error: unknown) => error);
  await eventually(() => steps(what).length > before, `the step ${what}`);
  await world.killWallet(home.paths);
  await under;
}

describe.skipIf(worldMissing)("a step that was cut off", { timeout: 300_000 }, () => {
  it("ends for an order inside the limits, which is on the marketplace once", async () => {
    await open(false);
    await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
    await cutOff("post", () => bot.tool("market_buy", NAMES));
    const state = async () => (await bot.tool("market_buy", { action: "list" })).data?.orders?.[0]?.state as string;
    // Either it went out, or it never left the wallet. The wallet service looks for it for two and a half minutes before it says so.
    const end = await eventually(async () => { const now = await state(); return ["placed", "failed"].includes(now) && now; }, "the order", 200_000);
    await ended();
    if (end === "failed") {
      expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(0);
      expect(await world.market.usdc(home.config.bot)).toBe(8_000_000n);
      await bot.tool("market_buy", NAMES);
      await eventually(async () => await state() === "placed", "the order after it", 60_000);
      await ended();
    }
    expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(6_000_000n);
  });

  it("ends for the owner's yes to an order", async () => {
    await open(false);
    const asked = await bot.tool("market_buy", NAMES);
    await cutOff("post", () => bot.yes(asked.data.ask as string));
    // Either it went out, or it waits for the owner as before. Which of the two is up to the moment of the kill.
    const order = asked.data.order as string;
    const read = await eventually(async () => { const seen = await bot.tool("market_buy", { action: "read", order }); return ["asked", "placed"].includes(seen.data?.state as string) && seen; }, "the order", 60_000);
    await ended();
    if (read.data.state === "asked") await bot.yes(await waiting(bot, "post"));
    await until(bot, order, "placed");
    await ended();
    expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(1);
  });

  it("ends for a cancel, and the money comes back once", async () => {
    await open(false);
    const { order } = await placed(bot, NAMES);
    await cutOff("cancel", () => bot.tool("market_buy", { action: "cancel", order }));
    // Whether it was sent is known for certain once it cannot land any more.
    await world.sleep(200_000);
    await bot.background.woke(200_000);
    await ended();
    await eventually(async () => {
      const { data } = await bot.tool("market_buy", { action: "cancel", order });
      return data?.state === "cancelled" || (await bot.tool("market_buy", { action: "read", order })).data?.state === "cancelled";
    }, "the cancel", 60_000);
    await ended();
    expect(await world.market.count("CancelTask", "bot")).toBe(1);
    expect(await world.market.usdc(home.config.bot)).toBe(8_000_000n);
  });

  it("ends for a payment, which goes out once", async () => {
    await open();
    const order = await delivered();
    const pay = await waiting(bot, "pay");
    await cutOff("pay", () => bot.yes(pay));
    await ended();
    const { data } = await bot.tool("market_buy", { action: "read", order });
    if (data.state !== "paid") {
      await bot.tool("market_buy", { action: "pay", order });
      await bot.yes(await waiting(bot, "pay"));
    }
    await until(bot, order, "paid");
    await ended();
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
  });

  it.each([["changes", "RequestChanges"], ["turn_down", "RejectTaskResult"]] as const)("ends for the decision %s, which goes out once", async (action, instruction) => {
    await open();
    const order = await delivered();
    const reason = "There are only two names. Please send ten.";
    const asked = await bot.tool("market_buy", { action, order, reason });
    await cutOff(action, () => bot.yes(asked.data.ask as string));
    await ended();
    const { data } = await bot.tool("market_buy", { action: "read", order });
    if (data.state === "delivered") {
      const again = await bot.tool("market_buy", { action, order, reason });
      await bot.yes(again.data.ask as string);
    }
    await until(bot, order, action === "changes" ? "changes" : "turned_down");
    await ended();
    expect((await world.market.landed()).filter(row => row.who === "bot" && row.steps.some(step => step.startsWith(instruction.slice(0, 6)))).length).toBe(1);
  });

  it.each([["cancel", "Cancel", "cancelled"], ["pay", "Accept", "paid"], ["changes", "Reques", "changes"], ["turn_down", "Reject", "turned_down"]] as const)(
    "ends when only the answer to %s got lost, and it is not sent again", async (action, instruction, state) => {
      await open(action !== "cancel");
      const order = action === "cancel" ? (await placed(bot, NAMES)).order : await delivered();
      await ended();
      const reason = "There are only two names. Please send ten.";
      const asked = action === "cancel" ? null : await bot.tool("market_buy", { action, order, reason });
      await world.market.loseAnswers(1);
      if (asked) await bot.yes(asked.data.ask as string); else await bot.tool("market_buy", { action, order });
      await until(bot, order, state);
      await ended();
      expect((await world.market.landed()).filter(row => row.who === "bot" && row.steps.some(step => step.startsWith(instruction)))).toHaveLength(1);
      // The request itself was unknown for a moment. It is looked up and ends as what it was: a yes that went through.
      if (asked) await eventually(() => bot.ctx.asks.get(asked.data.ask as string)?.state === "done", "the end of the request", 60_000);
      expect((await bot.ask("asks.list")).asks.filter(ask => ask.state === "open" || ask.state === "unknown")).toEqual([]);
    });

  it("ends also when the order was saved a moment too late, or its book is gone", async () => {
    await open(false);
    const { order } = await placed(bot, NAMES);
    await ended();
    await bot.stop();
    forgetDesks();
    const line = (op: string, ref: string, seq: number) => JSON.stringify({ seq, at: world.now() - 240_000, key: `step:${op}:begun`, type: "step", op, what: "cancel", state: "begun", ref }) + "\n";
    appendFileSync(home.paths.events, line(`buy:${order}:77:cancel`, order, 9_001) + line("buy:order-00000000:1:cancel", "order-00000000", 9_002));
    expect(stepsOpen(events(), world.now())).toBe(true);
    bot = await startBot(world, home, [module]);
    await ended();
    await bot.stop();
    forgetDesks();
    rmSync(join(dirname(home.paths.asks), "orders.json"));
    appendFileSync(home.paths.events, line(`buy:${order}:78:cancel`, order, 9_103));
    bot = await startBot(world, home, [module]);
    await ended();
    // The order itself is found again in the wallet and can still be called off.
    const found = await eventually(async () => (await bot.tool("market_buy", { action: "list" })).data?.orders?.[0], "the order");
    expect(said(bot).filter(text => text.startsWith("Found an order"))).toEqual([
      "Found an order of this wallet on the marketplace: \"Ten names for a cat\", 2.00 USDC held. Nobody took it yet. Wait for somebody, or cancel it and the money comes back."]);
    // It is known by its text when the same is asked for again, and stays one order.
    expect(await bot.tool("market_buy", NAMES)).toMatchObject({ ok: true, data: { state: "placed", order: found.order } });
    expect((await bot.tool("market_buy", { action: "list" })).data.orders).toHaveLength(1);
    expect(await bot.tool("market_buy", { action: "cancel", order: found.order })).toMatchObject({ data: { state: "cancelled" } });
    await ended();
  });
});
