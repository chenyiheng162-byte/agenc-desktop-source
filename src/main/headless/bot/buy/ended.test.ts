/** A turn-down that somebody else ends: the worker's wallet when the time is over, or the marketplace's reviewers. The owner hears once where the money went, and that it is final. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { module } from "./module.js";
import { hand, placed, said, take, until, worker, workersJob } from "./testing.js";

let world: World, home: BotHome, other: Party, bot: RunningBot;
afterEach(async () => { await stopBots(); await world?.close(); }, 30_000);

const HOUR = 3_600_000;
const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", deliver_hours: 24, review_hours: 24 };

describe.skipIf(worldMissing).each([["2.00 USDC", { reward_usdc: "2.00" }], ["0.02 SOL", { reward_sol: "0.02" }]] as const)("the end of a turned-down order for %s", { timeout: 180_000 }, (price, reward) => {
  async function turnedDown() {
    world = await startWorld();
    [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    bot = await startBot(world, home, [module]);
    const made = await placed(bot, { ...NAMES, ...reward });
    await take(other, made.task);
    await hand(other, made.task, "No.");
    await until(bot, made.order, "delivered");
    await bot.yes((await bot.tool("market_buy", { action: "turn_down", order: made.order, reason: "This is one word and no list of names." })).data.ask as string);
    return made;
  }
  async function disputed() {
    const made = await turnedDown();
    await eventually(async () => (await workersJob(other, made.task)).canDispute, "the worker to be able to dispute");
    await other.decide((await workersJob(other, made.task)).id, "dispute", "The job asked for names and No is one of them.");
    await until(bot, made.order, "disputed");
    return made;
  }
  // One piece of news with its receipt.
  const back = [expect.stringMatching(new RegExp(`^Money back: ${price.replace(".", "\\.")} for "Ten names for a cat" is in the bot's wallet again\\. It is final\\.\nReceipt for "Ten names for a cat"\nBack: ${price.replace(".", "\\.")}\n(?:Network fee: .+\n)?Status: final on Solana\nWhen: .+ UTC\nTransaction: \\[Solana transaction\\]\\(https:`))];
  const told = async (start: string) => {
    await eventually(() => said(bot).some(text => text.startsWith(start)), "the notice", 30_000);
    return said(bot).filter(text => text.startsWith("Money back") || text.startsWith("Payment sent"));
  };

  it("is told when the time is over and the worker's wallet was the first to end it", async () => {
    const { order } = await turnedDown();
    // This computer has no network at that moment.
    await world.market.cut(true, "bot");
    await world.sleep(73 * HOUR);
    await eventually(() => world.market.count("ExpireRejectFrozen", "worker"), "the end of the turn-down", 60_000);
    await world.market.cut(false, "bot");
    await until(bot, order, "refunded");
    expect(await told("Money back")).toEqual(back);
  });

  it("is told when the reviewers give the money back", async () => {
    const { order, task } = await disputed();
    await world.market.ruleOnTurnedDown({ task, payProvider: false });
    await until(bot, order, "refunded");
    expect(await told("Money back")).toEqual(back);
  });

  it("is told when the reviewers pay the worker", async () => {
    const { order, task } = await disputed();
    await world.market.ruleOnTurnedDown({ task, payProvider: true });
    await until(bot, order, "paid");
    expect(await told("Payment sent")).toEqual([expect.stringContaining(price)]);
  });
});
