/** A service is on offer only while its seller is there. It can be off in the moment of the yes, and back a moment later. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { answers, eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

const NAME = "Three boat names";

describe.skipIf(worldMissing)("a yes for a service that is off offer in that moment", { timeout: 240_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  /** The person said yes, and the service was off. */
  async function tooLate() {
    world = await startWorld();
    const seller = await world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") });
    const service = await seller.offer({ name: NAME, summary: "Three names for your boat.", usdc: "2.00" });
    const { bot, talk, yes } = await newBot(world, { sol: 0.5, usdc: 5 });
    const listed = async (there: boolean) => {
      await eventually(async () => (await bot.ctx.wallet.call("market.find", { query: NAME })).services.length === Number(there), there ? "the service on offer" : "the service off offer", 60_000);
    };
    const sells = async (enabled: boolean) => { await seller.owner.call("earn.set", { agentId: seller.agentId, enabled }); await listed(enabled); };
    const hire = () => talk("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_usdc: "2.00" });
    await listed(true);
    const first = await hire();
    expect(first).toMatchObject({ ok: true, data: { state: "asked" } });
    await sells(false);
    expect(await yes(first.data.ask)).toMatchObject({ ok: false, error: "gone", message: "That service is not taking jobs right now." });
    return { talk, yes, hire, sells, first };
  }

  it("is asked for anew as soon as the service is back, and then one yes orders it", async () => {
    const { yes, hire, sells, first } = await tooLate();
    await sells(true);
    const again = await hire();
    expect(again, wordsOf(again)).toMatchObject({ ok: true, data: { state: "asked", order: first.data.order, figures: { together: expect.stringContaining("2.00 USDC") } } });
    expect(again.data.ask).not.toBe(first.data.ask);
    const sent = await yes(again.data.ask);
    expect(sent, wordsOf(sent)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.count("HireFromListingHumanless", "bot")).toBe(1);
  });

  it("ends the order while the service stays off, so that nothing waits for a yes that cannot count", async () => {
    const { talk, hire, sells, first } = await tooLate();
    expect(await hire()).toMatchObject({ ok: false, error: "gone", message: "That service is not taking jobs right now." });
    expect((await talk("market_status")).data).toMatchObject({ asks: [], orders: [] });
    await sells(true);
    const later = await hire();
    expect(later, wordsOf(later)).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(later.data.order).not.toBe(first.data.order);
    expect(await world.market.count("HireFromListingHumanless", "bot")).toBe(0);
  });
});
