/** A connection that takes longer for the figures of an order than a chat waits. Until they are there nobody has ordered anything. */
import { afterEach, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

it.skipIf(worldMissing)("says that an order without its figures is not ordered yet, and the next look has the question", { timeout: 240_000 }, async () => {
  world = await startWorld();
  const { talk, yes } = await newBot(world, { sol: 0.2, usdc: 5 });
  await world.market.pace(6_000, "bot");
  const first = await talk("market_buy", { action: "post", title: "Name a bird", request: "Name one bird of the coast.", deliver: "One name.", reward_usdc: "1.00" });
  expect(first).toMatchObject({ ok: true, data: { order: expect.any(String) } });
  expect(first.data.ask).toBeUndefined();
  expect(wordsOf(first)).toBe(`"Name a bird" for 1.00 USDC is not ordered yet: the marketplace takes long to give the figures. Do not order it again. Call market_buy with action read and order ${first.data.order} now, it says whether this needs a yes.`);
  const status = await talk("market_status");
  expect(status.data.orders).toMatchObject([{ order: first.data.order, state: "not ordered yet, its figures are being read" }]);
  await world.market.pace(0, "bot");
  const asked = await eventually(async () => { const now = await talk("market_buy", { action: "read", order: first.data.order }); return now.data?.figures && now; }, "the question", 90_000);
  expect(asked.data).toMatchObject({ state: "asked", figures: { together: expect.stringContaining("1.00 USDC") } });
  expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(0);
  await yes(asked.data.ask);
  await eventually(async () => await world.market.count("CreateTaskHumanless", "bot") === 1, "the job on the marketplace", 60_000);
});
