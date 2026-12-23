/** A hire is held to what its conversation saw: the price, the description and the time to deliver. Without a look or a highest price the owner decides. */
import { afterEach, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { SeenService } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { answers, eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { module } from "./module.js";
import { buyLimits } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot, seller: Party;
afterEach(async () => { await stopBots(); await world?.close(); }, 40_000);

const NAME = "Three boat names";
const offer = (usdc: string, more: object = {}) => seller.offer({ name: NAME, summary: "Three names for your boat.", usdc, places: 3, ...more });
const usdc = () => world.market.usdc(home.config.bot);
const hires = () => world.market.count("HireFromListingHumanless", "bot");
const listed = async (): Promise<ServiceView | undefined> => (await bot.ctx.wallet.call("market.find", { query: NAME })).services.find(row => row.name === NAME);
/** What market_find shows of the service now. */
async function look(ready: (row: ServiceView) => boolean = () => true): Promise<SeenService> {
  const { price, specHashHex, deliverySecs } = await eventually(async () => { const row = await listed(); return row && ready(row) ? row : null; }, "the service as it is now", 60_000);
  return { price: price.units!, mint: USDC_MINT, specHash: specHashHex!, deliverySecs };
}
let calls = 0;
const hire = (service: string, seen?: SeenService, more: object = {}) => bot.ask("tool.call", { name: "market_buy", session: "chat", call: `seen:${++calls}`, ...(seen && { seen }),
  args: { action: "hire", service, request: `Names for a small blue sailing boat, number ${calls}.`, ...more } });

async function start(): Promise<void> {
  world = await startWorld();
  [home, seller] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 20 }), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
  bot = await startBot(world, home, [module]);
  await bot.ask("limits.set", { limits: buyLimits(world.now(), { perOrderCents: 500, totalCents: 2_000 }), secret: home.secret });
}

describe.skipIf(worldMissing)("a hire inside the limits", { timeout: 240_000 }, () => {
  it("orders nothing at another price than the one that was seen, and goes out at that one", async () => {
    await start();
    const id = await offer("1.00"), seen = await look();
    expect(await offer("3.00")).toBe(id);
    const raised = await look(row => row.price.units === "3000000");
    // Also when the call would pay as much as that.
    for (const more of [{}, { max_usdc: "4.00" }]) expect(await hire(id, seen, more)).toMatchObject({ ok: false, error: "changed", again: "now",
      message: "This service costs 3.00 USDC now, not what market_find showed. Nothing was ordered. Look at it again with market_find and tell the person." });
    expect([await hires(), await usdc()]).toEqual([0, 20_000_000n]);
    expect((await bot.ask("asks.list")).asks).toEqual([]);
    expect(await hire(id, raised)).toMatchObject({ ok: true, data: { state: "placed", price: "3.00 USDC" } });
    expect([await hires(), await usdc()]).toEqual([1, 17_000_000n]);
  });

  it("orders nothing when the description changed since it was seen", async () => {
    await start();
    const id = await offer("1.00"), seen = await look();
    expect(await offer("1.00", { summary: "One name for your boat." })).toBe(id);
    await look(row => row.specHashHex !== seen.specHash);
    expect(await hire(id, seen, { max_usdc: "1.00" })).toMatchObject({ ok: false, error: "changed", message: expect.stringContaining("changed its description or its time to deliver since market_find showed it. Nothing was ordered.") });
    expect([await hires(), await usdc()]).toEqual([0, 20_000_000n]);
  });

  it("waits for the owner with the price of now when it was never seen and names no highest price", async () => {
    await start();
    const id = await offer("3.00");
    await look();
    const asked = await hire(id);
    expect(asked).toMatchObject({ ok: true, data: { state: "asked", price: "3.00 USDC", notes: expect.arrayContaining([expect.stringContaining("So it needs a yes.")]) } });
    expect([await hires(), await usdc()]).toEqual([0, 20_000_000n]);
    // Asking for the quote anew does not send it either.
    const { quote } = await bot.ask("asks.quote", { id: asked.data!.ask as string });
    expect(quote).toMatchObject({ total: expect.stringContaining("3.00 USDC") });
    await bot.yes(asked.data!.ask as string);
    await eventually(async () => await hires() === 1, "the order after the yes", 60_000);
    expect(await usdc()).toBe(17_000_000n);
    // A highest price is a price that was named.
    expect(await hire(id, undefined, { max_usdc: "3.00" })).toMatchObject({ ok: true, data: { state: "placed" } });
  });
});
