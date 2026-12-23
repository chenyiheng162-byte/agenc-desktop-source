/** What is said to be missing is enough once it is there, to the lamport: for an order and for a decision on a delivery. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { forgetDesks, module } from "./module.js";
import { hand, placed, shown, take, until, worker } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);

/** The wallet service keeps 200,000 lamports aside for an order, and this network wants 890,880 to stay in every account. */
const ASIDE = 200_000n, STAYS = 890_880n;
const missing = (warning: string | undefined) => BigInt(Math.round(Number(/We estimate the bot needs ([\d.]+) SOL/.exec(warning ?? "")?.[1] ?? 0) * 1e9));
const inSol = (costs: readonly { asset: string; units: string }[]) => BigInt(costs.find(cost => cost.asset === "SOL")!.units);

describe.skipIf(worldMissing).each([["USDC", { reward_usdc: "1.00" }], ["SOL", { reward_sol: "0.02" }]] as const)("enough money for a job paid in %s", { timeout: 180_000 }, (_, reward) => {
  const JOB = { action: "post", title: "Test email titles", request: "List three invented email subjects in English, one per line.", ...reward, deliver_hours: 24, review_hours: 24 };

  it("is warned of and refused one lamport below, and posted once with it", async () => {
    world = await startWorld();
    home = await world.enrolledHome({ sol: 0.012, usdc: 1 });
    bot = await startBot(world, home, [module]);
    const asked = await bot.tool("market_buy", JOB);
    const id = asked.data.ask as string, set = (amount: bigint) => world.market.setBalance(home.config.bot, amount);
    const first = await shown(bot, id);
    const needs = inSol(first.costs) + ASIDE + STAYS;
    // The page and the chat name the same sum, rounded up to 0.001 SOL, and what of it stays.
    const gap = needs - 12_000_000n;
    expect(missing(first.warning)).toBe((gap + 999_999n) / 1_000_000n * 1_000_000n);
    expect(first.warning).toMatch(/ The network may require keeping up to 0\.001 SOL\.$/);
    expect(asked.data.notes[0]).toBe(`${first.warning} The AgenC screen shows where to send it.`);

    await set(needs - 1n);
    expect(missing((await shown(bot, id)).warning)).toBe(1_000_000n);
    await expect(bot.yes(id)).rejects.toMatchObject({ error: "low_money", message: expect.stringMatching(/^We estimate the bot needs 0\.001 SOL more\. The network may require keeping up to 0\.001 SOL\. Nothing was sent\. Check the balance before adding funds\.$/) });
    expect(await world.market.count("CreateTaskHumanless")).toBe(0);
    // Right after the top up the page must not show the old balance.
    await set(needs);
    expect((await shown(bot, id)).warning).toBeUndefined();
    expect(await bot.yes(id)).toMatchObject({ ask: { state: "done" } });
    await until(bot, asked.data.order as string, "placed");
    expect(await world.market.count("CreateTaskHumanless")).toBe(1);
  });

  it("is enough with exactly what the first warning named", async () => {
    world = await startWorld();
    home = await world.enrolledHome({ sol: 0.012, usdc: 1 });
    bot = await startBot(world, home, [module]);
    const asked = await bot.tool("market_buy", JOB);
    const { warning } = await shown(bot, asked.data.ask as string);
    await world.market.setBalance(home.config.bot, 12_000_000n + missing(warning));
    expect((await shown(bot, asked.data.ask as string)).warning).toBeUndefined();
    expect(await bot.yes(asked.data.ask as string)).toMatchObject({ ask: { state: "done" } });
    expect(await world.market.count("CreateTaskHumanless")).toBe(1);
  });

  it("is the same for a decision on the delivery", async () => {
    world = await startWorld();
    let other: Party;
    [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    bot = await startBot(world, home, [module]);
    const { order, task } = await placed(bot, JOB);
    await take(other, task);
    await hand(other, task, "No.");
    await until(bot, order, "delivered");
    const down = await bot.tool("market_buy", { action: "turn_down", order, reason: "Three subjects were asked for, this is one word." });
    const id = down.data.ask as string;
    const needs = inSol((await shown(bot, id)).costs) + STAYS;
    await world.market.setBalance(home.config.bot, needs - 1n);
    await bot.ctx.reader.call("overview", { fresh: true });
    const { warning } = await shown(bot, id);
    // Only the fee and what stays. The sentence about an order does not stand here.
    expect(warning).toBe("We estimate the bot needs 0.001 SOL more.");
    await expect(bot.yes(id)).rejects.toMatchObject({ error: "low_money" });
    expect(await world.market.count("RejectAndFreeze", "bot")).toBe(0);
    await world.market.setBalance(home.config.bot, needs);
    expect((await shown(bot, id)).warning).toBeUndefined();
    expect(await bot.yes(id)).toMatchObject({ ask: { state: "done" } });
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "turned_down" } });
  });
});
