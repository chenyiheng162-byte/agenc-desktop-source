/** Two services can have the same name and the same price. Only the id says who is hired, and who hires is charged once. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { answers, eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { buyLimits, until, waiting } from "./testing.js";

let world: World, home: BotHome, bot: RunningBot, wanted: Party, other: Party;
afterEach(async () => { await stopBots(); await world?.close(); }, 40_000);

const NAME = "Three boat names";
const WISH = "Names for a small blue sailing boat.";
const THEIRS = "Aurora, Brisa, Calina.", OTHERS = "Dolphin, Echo, Foam.";
const usdc = () => world.market.usdc(home.config.bot);
const hires = () => world.market.count("HireFromListingHumanless", "bot");
/** Orders at one provider, whatever became of them. */
const ordersAt = async (who: Party) => (await who.owner.call("jobs.list", { agentId: who.agentId, limit: 50 })).jobs.filter(job => job.role === "working").length;
const offered = (who: Party, usdcPrice = "2.00", places?: number) => who.offer({ name: NAME, summary: "Three names for your boat.", usdc: usdcPrice, ...(places && { places }) });
const hire = (service: string, more: object = {}, session = "chat") => bot.tool("market_buy", { action: "hire", service, request: WISH, max_usdc: "2.00", ...more }, session);

async function start(alone: boolean): Promise<void> {
  world = await startWorld();
  [home, wanted, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }),
    world.party("wanted", { sol: 2, usdc: 5 }, { executor: answers(THEIRS) }), world.party("other", { sol: 2, usdc: 5 }, { executor: answers(OTHERS) })]);
  bot = await startBot(world, home, MODULES);
  if (alone) await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
}
/** The ids the marketplace has on offer under this name, for the wallet that orders. */
const listed = async () => (await bot.ctx.wallet.call("market.find", { query: NAME })).services.filter(row => row.name === NAME).map(row => row.listing).sort();

describe.skipIf(worldMissing)("a service hired by its id", { timeout: 240_000 }, () => {
  it.each([["inside the limits", true], ["with a yes", false]] as const)("is the one that was named and is paid once, when another has its name and price and the call comes four times at once (%s)", async (_how, alone) => {
    await start(alone);
    const [id, twin] = [await offered(wanted), await offered(other)];
    await eventually(async () => (await listed()).length === 2, "both services on offer", 60_000);
    expect(await listed()).toEqual([id, twin].sort());

    const args = { action: "hire", service: id, request: WISH, max_usdc: "2.00" };
    const call = { name: "market_buy", args, session: "chat", call: "call_0" };
    const all = await Promise.all([bot.ask("tool.call", call), bot.ask("tool.call", call), bot.ask("tool.call", { ...call, call: "call_1" }), bot.ask("tool.call", { ...call, session: "chat-2" })]);
    const orders = new Set(all.map(answer => answer.data?.order));
    expect(orders.size).toBe(1);
    const order = [...orders][0] as string;
    expect(order).toMatch(/^order-/);
    if (!alone) {
      const asks = (await bot.ask("asks.list")).asks.filter(ask => ask.kind === "hire" && ask.state === "open");
      expect(asks).toHaveLength(1);
      expect(await hires()).toBe(0);
      expect(await bot.yes(asks[0]!.id)).toMatchObject({ ask: { state: "done" } });
    }
    const read = await until(bot, order, "delivered");
    expect(read.data.delivery.text).toBe(THEIRS);
    expect(await hires()).toBe(1);
    expect(await usdc()).toBe(6_000_000n);
    expect([await ordersAt(wanted), await ordersAt(other)]).toEqual([1, 0]);
    // The call once more after all that is still the same order, although the service has no free place and is off the
    // marketplace until it is paid. With less to pay, or for something else, it is not that order.
    expect((await hire(id)).data?.order).toBe(order);
    expect((await hire(id, { max_usdc: undefined }, "chat-2")).data?.order).toBe(order);
    for (const other of [{ max_usdc: "1.00" }, { request: "Names for a big red fishing boat." }]) {
      const refused = await hire(id, other);
      expect(refused).toMatchObject({ ok: false });
      expect(refused.data?.order).toBeUndefined();
    }
    expect(await hires()).toBe(1);
    await bot.yes(await waiting(bot, "pay"));
    await until(bot, order, "paid");
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect(await usdc()).toBe(6_000_000n);
  });

  it("stays one order when the same call comes three times at once and two of them look at the service only after it is full", async () => {
    await start(true);
    const id = await offered(wanted);
    await eventually(async () => (await listed()).includes(id), "the service on offer", 60_000);
    // The first call after a start looks for news before its own step. From here on all three go at once.
    await bot.tool("market_status");
    const { wallet } = bot.ctx, call = wallet.call.bind(wallet) as typeof wallet.call;
    let looks = 0;
    const slow = vi.spyOn(wallet, "call").mockImplementation((async (method: Parameters<typeof wallet.call>[0], ...rest: unknown[]) => {
      if (method === "market.find" && ++looks > 1) await eventually(async () => (await call("market.find", { query: NAME })).services.length === 0, "the service to be full", 60_000);
      return (call as (...all: unknown[]) => Promise<unknown>)(method, ...rest);
    }) as typeof wallet.call);
    const all = await Promise.all([hire(id), hire(id, { max_usdc: undefined }, "chat-2"), hire(id, {}, "chat-3")]);
    slow.mockRestore();
    expect(looks).toBeGreaterThan(2);
    expect(new Set(all.map(answer => answer.data?.order)).size).toBe(1);
    expect(all[0]!.data?.order).toMatch(/^order-/);
    // Another request is another order, and there is no place for it.
    expect(await hire(id, { request: "Names for a big red fishing boat." })).toMatchObject({ ok: false, error: "gone" });
    expect([await hires(), await usdc()]).toEqual([1, 6_000_000n]);
  });

  it("is refused when it is off the marketplace for good, also after somebody else took over its name", async () => {
    await start(true);
    const old = await offered(wanted);
    const agent = async () => (await wanted.owner.call("overview", { fresh: true })).agents.find(row => row.id === wanted.agentId)!;
    const { id: offerId } = (await agent()).earn.offers.find(row => row.name === NAME)!;
    await wanted.owner.call("earn.retireOffer", { agentId: wanted.agentId, offerId });
    await eventually(async () => !(await agent()).earn.offers.some(row => row.name === NAME && row.status === "live"), "the service to be off", 60_000);
    const heir = await offered(other);
    expect(heir).not.toBe(old);

    const refused = await hire(old);
    expect(refused).toMatchObject({ ok: false });
    // The bot is not sent to the new one by its id either. A person chooses who is paid.
    expect(JSON.stringify(refused)).not.toContain(heir);
    expect([await hires(), await usdc()]).toEqual([0, 8_000_000n]);
    await eventually(async () => (await listed()).join() === heir, "only the new one on offer", 60_000);
    // Twice more at once, and once by its name in place of the id.
    for (const again of await Promise.all([hire(old), hire(old, {}, "chat-2"), hire(NAME)])) expect(again).toMatchObject({ ok: false });
    expect([await hires(), await usdc(), await ordersAt(other)]).toEqual([0, 8_000_000n, 0]);

    const placed = await hire(heir);
    expect(placed).toMatchObject({ ok: true, data: { state: "placed" } });
    expect((await until(bot, placed.data!.order as string, "delivered")).data.delivery.text).toBe(OTHERS);
    expect([await hires(), await usdc(), await ordersAt(wanted), await ordersAt(other)]).toEqual([1, 6_000_000n, 0, 1]);
  });

  it("stays one order when its provider raises the price and the same call comes again", async () => {
    await start(true);
    const id = await offered(wanted, "1.00", 3);
    await eventually(async () => (await listed()).includes(id), "the service on offer", 60_000);
    const first = await hire(id);
    expect(first).toMatchObject({ ok: true, data: { state: "placed" } });
    const order = first.data!.order as string;
    expect(await offered(wanted, "2.00", 3)).toBe(id);
    await eventually(async () => (await other.owner.call("market.find", { query: NAME })).services.some(row => row.price.units === "2000000"), "the new price", 60_000);
    expect((await hire(id)).data?.order).toBe(order);
    expect((await hire(id, {}, "chat-2")).data?.order).toBe(order);
    expect([await hires(), await usdc()]).toEqual([1, 7_000_000n]);
    // A second one of the same is wanted: with a name of its own it is a new order, at the new price.
    const second = await hire(id, { operation_id: "6f1b2c3d-0000-4000-8000-000000000001" });
    expect(second.data?.order).not.toBe(order);
    await eventually(async () => await hires() === 2, "the second hire", 60_000);
    expect((await hire(id, { operation_id: "6f1b2c3d-0000-4000-8000-000000000001" })).data?.order).toBe(second.data?.order);
    expect([await hires(), await usdc()]).toEqual([2, 5_000_000n]);
  });

  it("is not paid at a price its provider raised after the bot read it", async () => {
    await start(true);
    const id = await offered(wanted, "1.00");
    await eventually(async () => (await listed()).includes(id), "the service on offer", 60_000);
    // The same service with a new price: a provider changes it by its name.
    expect(await offered(wanted, "3.00")).toBe(id);
    await eventually(async () => (await other.owner.call("market.find", { query: NAME })).services.some(row => row.price.units === "3000000"), "the new price", 60_000);
    expect(await hire(id, { max_usdc: "1.00" })).toMatchObject({ ok: false, error: "bad_input", message: "This service costs 3.00 USDC. That is above the 1.00 USDC you allowed." });
    expect([await hires(), await usdc()]).toEqual([0, 8_000_000n]);
  });
});
