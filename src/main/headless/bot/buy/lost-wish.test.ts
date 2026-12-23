/** A wish for changes whose answer was lost: the next delivery says that it went through, also when that one is paid before anybody looked the wish up. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { hand, handAgain, take, worker } from "./testing.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

it.skipIf(worldMissing)("ends a wish for changes with the next delivery, and nothing stays on its way", { timeout: 180_000 }, async () => {
  world = await startWorld();
  const other = await world.party("worker", { sol: 1, usdc: 5 }).then(worker), { bot, talk, yes } = await newBot(world, { sol: 1, usdc: 5 });
  const posted = await talk("market_buy", { action: "post", title: "A line", request: "Send one line of text about a cat, please.", reward_usdc: "2.00" }), { order } = posted.data;
  await yes(posted.data.ask);
  const task = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId, limit: 20 })).jobs.find(job => job.task && job.status === "waiting")?.task, "the order");
  await take(other, task);
  await hand(other, task, "The first line.");
  const read = (text: string) => eventually(async () => { const now = await talk("market_buy", { action: "read", order }); return now.data?.delivery?.text === text && now.data.ask && now; }, text, 60_000);
  await read("The first line.");

  const wish = await talk("market_buy", { action: "changes", order, reason: "Please write it about a dog." });
  await world.market.cutOnSend("bot");
  expect(await yes(wish.data.ask)).toMatchObject({ data: { state: "unknown" } });
  const again = () => handAgain(world, other, task, "The second line.");
  await again().catch(again);
  expect(bot.ctx.asks.get(wish.data.ask)!.state).toBe("unknown");
  await world.market.cut(false, "bot");
  const second = await read("The second line.");
  expect(await yes(second.data.ask)).toMatchObject({ data: { state: "done" } });
  await world.sleep(10 * 60_000);
  const status = await eventually(async () => { const now = await talk("market_status"); return !now.data!.pending && now; }, "nothing on its way", 30_000);
  expect(status.data).toMatchObject({ orders: [], asks: [] });
  expect(bot.ctx.asks.get(wish.data.ask)).toMatchObject({ state: "done", outcome: "Changes to \"A line\" were asked for." });
  expect([await world.market.count("RequestChanges", "bot"), await world.market.count("AcceptTaskResult", "bot")]).toEqual([1, 1]);
});
