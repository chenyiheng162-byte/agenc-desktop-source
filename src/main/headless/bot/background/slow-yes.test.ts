/** A yes whose figures take longer than a call. It stays the person's yes: the bot brings it once more and asks nobody again. */
import { afterEach, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { SOON_MS } from "./chat.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

it.skipIf(worldMissing)("is brought again as a yes, not as a question", { timeout: 240_000 }, async () => {
  world = await startWorld();
  const { main: to } = await world.party("somebody", { sol: 1 }), { talk } = await newBot(world, { sol: 0.2, usdc: 5 });
  const { data: { ask } } = await talk("market_wallet", { action: "send", to, amount: "2", asset: "USDC" });
  await world.sleep(SOON_MS + 1_000);
  await world.market.pace(20_000, "bot");
  const late = await talk("market_answer", { ask, answer: "yes" });
  expect(wordsOf(late)).toBe(`The marketplace takes long to give the figures. Nothing was sent. Call market_answer with ask ${ask} and answer yes in a moment.`);
  expect(await world.market.usdc(to)).toBe(0n);
  await world.market.pace(0, "bot");
  expect(await talk("market_answer", { ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
  expect(await world.market.usdc(to)).toBe(2_000_000n);
});
