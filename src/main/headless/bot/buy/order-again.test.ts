/**
 * A wallet from a backup knows its orders by their keys, and the notes here begin anew. The same words can then name an order
 * from before. One that is still open is that order. One that is over leaves room for a new one.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MODULES } from "../registry.js";
import { startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { forgetDesks } from "./module.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

const WISH = { action: "post", title: "Name a bird", request: "Name one bird of the coast.", reward_usdc: "1.00" };

/** The wallet is as it was, and nothing here remembers an order or an answer, as after a backup came back. */
async function withoutNotes({ home, bot }: Awaited<ReturnType<typeof newBot>>) {
  await bot.stop();
  forgetDesks();
  for (const file of ["orders.json", "asks.json"]) rmSync(join(home.paths.home, "state", file));
  const again = await startBot(world, home, MODULES);
  await eventually(() => again.background.context(), "the wallet service");
  return chatWith(world, again, "chat-2");
}

describe.skipIf(worldMissing)("the same order after the notes about orders are gone", { timeout: 180_000 }, () => {
  it("is asked about anew when the one from before was refused, and goes out once after a yes", async () => {
    world = await startWorld();
    const before = await newBot(world, { sol: 0.2, usdc: 5 });
    const first = await before.talk("market_buy", WISH);
    expect(await before.no(first.data.ask)).toMatchObject({ data: { state: "declined" } });
    const { talk, yes } = await withoutNotes(before);
    const asked = await eventually(async () => { const now = await talk("market_buy", WISH); return (now.ok || now.error !== "busy") && now; }, "the look for orders from before", 60_000);
    expect(asked, wordsOf(asked)).toMatchObject({ ok: true, data: { state: "asked", figures: { together: expect.stringContaining("1.00 USDC") } } });
    await yes(asked.data.ask);
    await eventually(async () => await world.market.count("CreateTaskHumanless", "bot") === 1, "the job on the marketplace", 60_000);
  });

  it("is a new one when the one from before was paid, and the same one while that is open or has a name of its own", async () => {
    world = await startWorld();
    const service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix: "Three lines." });
    const hire = { action: "hire", service, request: "A haiku for a postcard.", max_sol: "0.05" }, named = { ...hire, request: "A haiku for a mug.", operation_id: "6f1b2c3d-0000-4000-8000-000000000001" };
    const before = await newBot(world, { sol: 1 }), placed = () => world.market.count("HireFromListingHumanless", "bot");
    for (const [count, wish] of [[1, hire], [2, named]] as const) {
      const asked = await before.talk("market_buy", wish);
      await before.yes(asked.data.ask);
      await eventually(async () => await placed() === count, "the order on the marketplace", 60_000);
      const delivered = await eventually(async () => { await world.market.workOnce(); const now = await before.talk("market_buy", { action: "pay", order: asked.data.order }); return now.data?.figures && now; }, "the question about the delivery", 90_000);
      await before.yes(delivered.data.ask);
      await eventually(async () => await world.market.count("AcceptTaskResult", "bot") === count, "the payment", 60_000);
    }
    const { talk, yes } = await withoutNotes(before);
    const asked = await eventually(async () => { const now = await talk("market_buy", hire); return (now.ok || now.error !== "busy") && now; }, "the look for orders from before", 60_000);
    expect(asked, wordsOf(asked)).toMatchObject({ ok: true, data: { state: "asked", figures: { together: expect.stringContaining("0.02 SOL") } } });
    await yes(asked.data.ask);
    await eventually(async () => await placed() === 3, "the new order", 60_000);
    // While it is open the same words are this order, and a name of one's own is one purchase for good.
    expect(await talk("market_buy", hire)).toMatchObject({ ok: true, data: { order: asked.data.order } });
    const same = await talk("market_buy", named);
    expect(same.data?.state, wordsOf(same)).toBe("paid");
    expect(await placed()).toBe(3);
  });
});
