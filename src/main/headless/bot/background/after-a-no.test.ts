/** A no is no end: in the chat the person's next word can be a yes, and what comes then is a question again. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("after a no", { timeout: 120_000 }, () => {
  it("the same can be asked again when the person wants it after all, and until then nothing goes out", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix: "Three lines." });
    const { talk, yes, no } = await newBot(world, { sol: 0.5, usdc: 5 });
    for (const [name, args] of [["market_wallet", { action: "send", to, amount: "2", asset: "USDC" }], ["market_buy", { action: "hire", service, request: "A haiku for a postcard.", max_sol: "0.05" }]] as const) {
      const first = await talk(name, args);
      expect(await no(first.data.ask)).toMatchObject({ ok: true, data: { state: "declined" } });
      // The model by itself, right after the no.
      expect(await talk(name, args)).toMatchObject({ ok: false, error: "declined" });
      // "Hm, do it after all." The old question is over, and the answer says how a new one comes.
      const late = await yes(first.data.ask);
      expect(late).toMatchObject({ ok: true, data: { state: "declined" } });
      expect(wordsOf(late)).toMatch(/^Nothing was sent\. It was answered with no before\. When the person wants it after all, call the tool that asked for it once more\./);
      await world.sleep(10_000);
      const again = await talk(name, args);
      expect(again).toMatchObject({ ok: true, data: { state: "asked", figures: expect.anything() } });
      expect(again.data.ask).not.toBe(first.data.ask);
      expect([await world.market.usdc(to), await world.market.count("HireFromListingHumanless", "bot")]).toEqual([name === "market_buy" ? 2_000_000n : 0n, 0]);
      expect(await yes(again.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    }
    expect([await world.market.usdc(to), await world.market.count("HireFromListingHumanless", "bot")]).toEqual([2_000_000n, 1]);
  });
});
