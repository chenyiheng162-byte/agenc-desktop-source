/** Following an order: every change is told once, whoever looks first and however old the other look is. */
import { afterEach, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { deskOf, forgetDesks, module } from "./module.js";
import { buyLimits, hand, placed, said, take, until, waiting, worker } from "./testing.js";

let world: World, home: BotHome, other: Party, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 };

describe.skipIf(worldMissing)("following an order", { timeout: 180_000 }, () => {
  it("tells a delivery once, also when the wallet's list is older than what the chat has seen", async () => {
    world = await startWorld();
    [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    // Slow ticks: here only the test looks.
    bot = await startBot(world, home, [module], { quickMs: 3_600_000, slowMs: 3_600_000 });
    const { order, task } = await placed(bot, NAMES);
    await until(bot, order, "placed");
    const desk = deskOf(bot.ctx);
    const wallet = desk.ctx.wallet;
    let release = () => {}, listed = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    desk.ctx = { ...desk.ctx, wallet: { ...wallet, call: (async (method: string, params: unknown) => {
      const answer = await (wallet.call as (m: string, p: unknown) => Promise<unknown>)(method, params);
      if (method === "jobs.list") { listed = true; await held; }
      return answer;
    }) as WalletClient["call"] } };
    const slow = desk.follow(true);
    await eventually(() => listed, "the list");
    desk.ctx = { ...desk.ctx, wallet };
    // Meanwhile the job is taken and delivered, and the chat reads that.
    await take(other, task);
    await hand(other, task, "Smoke\nAsh");
    await until(bot, order, "delivered");
    release();
    await slow;
    expect(desk.order(order).state).toBe("delivered");
    await desk.follow(true);
    expect(bot.ctx.events.last("order").map(event => event.state).reverse().filter(state => state !== "placed" && state !== "taken")).toEqual(["delivered"]);
    expect(said(bot).filter(text => text.includes("was delivered"))).toHaveLength(1);
  });

  it("takes over an order the wallet names while nothing of ours is open, and says once what to do", async () => {
    world = await startWorld();
    [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
    // Past this module, as after a restore: the wallet finds an order on the marketplace that nobody here remembers.
    const { job } = await bot.ctx.wallet.call("market.post", { agentId: home.config.agentId, request: "Ten names for a cat\n\nOne per line.", reward: { mint: USDC_MINT, decimals: 6, units: "2000000" }, deadlineDays: 2, idempotencyKey: "from-another-life" });
    const found = () => said(bot).filter(text => text.startsWith("Found an order"));
    await eventually(() => found().length > 0, "the found order", 60_000);
    expect(found()).toEqual(["Found an order of this wallet on the marketplace: \"Ten names for a cat\", 2.00 USDC held. Nobody took it yet. Wait for somebody, or cancel it and the money comes back."]);
    const { data } = await bot.tool("market_buy", { action: "list" });
    expect(data.orders).toEqual([expect.objectContaining({ state: "placed", price: "2.00 USDC", task: expect.any(String), link: expect.stringContaining("https://agenc.ag/tasks/") })]);
    // From here on it is an order like every other one.
    const task = (await eventually(async () => (await bot.ctx.wallet.call("jobs.get", { jobId: job.id })).job.task, "the task"))!;
    await take(other, task);
    await hand(other, task, "Smoke\nAsh");
    await until(bot, data.orders[0].order, "delivered");
    await bot.yes(await waiting(bot, "pay"));
    await eventually(() => said(bot).some(text => text.startsWith("Payment sent")), "the receipt", 60_000);
    expect(found()).toHaveLength(1);
    expect(said(bot).filter(text => text.includes("was delivered"))).toHaveLength(1);
  });
});
