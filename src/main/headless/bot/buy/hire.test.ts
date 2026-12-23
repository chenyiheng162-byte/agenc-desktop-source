/** A service is hired in SOL and in USDC, inside and above the owner's limits. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots } from "../testing/bot.js";
import { answers, eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { sol, words as amountText } from "../money.js";
import { module } from "./module.js";
import { buyLimits, shown, until, waiting } from "./testing.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); }, 30_000);

const POET = {
  name: "Haiku Writer", category: "writing", summary: "A three-line poem about anything you name.", priceLamports: 20_000_000n,
  inputs: ["Topic", "Mood"], outputs: ["Three lines of text"], replyPrefix: "old pond / a frog jumps in / the sound of water",
};

describe.skipIf(worldMissing)("a hired service", { timeout: 120_000 }, () => {
  it("checks empty selectors and extra service IDs using real buyer actions in the sandbox", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const listing = await world.market.addService(POET);
    const bot = await startBot(world, home, [module]);
    const input = { action: "post", title: "Test a named order", request: "Write one sentence about bread.", reward_usdc: "1.00" };
    let first: string | undefined;
    for (const empty of ["", "  "]) {
      const proposed = await bot.tool("market_buy", { ...input, service: empty, order: empty });
      expect(proposed).toMatchObject({ok:true,data:{state:"asked"}});
      first ??= proposed.data.ask as string;
      expect(proposed.data.ask).toBe(first);
    }
    const blocked = await bot.tool("market_buy", { ...input, service: listing });
    expect(blocked).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("Nothing was ordered. Only hire orders from a service.") });
    expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(0);
    expect(await world.market.count("HireFromListingHumanless", "bot")).toBe(0);
  });

  it("never redirects a missing hire to a different listing", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const other = await world.market.addService(POET);
    const bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now(), { payAlone: true }), secret: home.secret });
    const request = {action:"hire",request:"A haiku for a postcard.",fields:{Topic:"A lighthouse",Mood:"calm"},max_sol:"0.05"};
    const missing = await bot.tool("market_buy",{...request,service:home.config.owner});
    expect(missing).toMatchObject({ok:false,error:"gone"});
    if(missing.ok) throw new Error("expected unavailable");
    expect(await world.market.count("HireFromListingHumanless", "bot")).toBe(0);
    expect(missing.message).toContain("Tell the person. If they want another one, market_find shows them.");
    expect(await bot.tool("market_buy",{...request,service:other})).toMatchObject({ok:true,data:{state:"placed"}});
  });

  it("keeps a named service out of a public post and an existing order out of another hire", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const listing = await world.market.addService(POET);
    const bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
    const original = await bot.tool("market_buy", { action: "post", request: "Name a bird of the coast.", reward_usdc: "1.00" });
    expect(original).toMatchObject({ ok: true, data: { state: "placed" } });
    const before = await world.market.count("CreateTaskHumanless", "bot");
    expect(before).toBe(1);
    const usdc = await world.market.usdc(home.config.bot);
    const sol = await world.market.balance(home.config.bot);
    const hire = { action: "hire", service: listing, request: "A haiku for a postcard.", fields: { Topic: "A lighthouse", Mood: "calm" } };
    // A field that is sent empty names nothing.
    expect(await bot.tool("market_buy", { ...hire, order: "", service: "" })).toMatchObject({ ok: false, message: "Give the id of a service from market_find." });
    const again = await bot.tool("market_buy", { ...hire, order: original.data.order });
    const wrong = await bot.tool("market_buy", { action: "post", service: listing, request: "Name a fish of the coast.", reward_usdc: "1.00" });
    const after = await world.market.count("CreateTaskHumanless", "bot");
    const newCost = {usdc:usdc-await world.market.usdc(home.config.bot),sol:sol-await world.market.balance(home.config.bot)};
    expect(again).toMatchObject({ ok: false, error: "bad_input" });
    expect(wrong).toMatchObject({ ok: false, error: "bad_input" });
    expect(after).toBe(before);
    expect(newCost).toEqual({usdc:0n,sol:0n});
    expect(await bot.tool("market_buy",{action:"read", order:original.data.order})).toMatchObject({ok:true,data:{order:original.data.order}});
  });

  it("asks for what the provider needs, goes out inside the limits, and is paid by the bot where the owner allows it", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const service = await world.market.addService(POET);
    const bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now(), { payAlone: true }), secret: home.secret });

    const missing = await bot.tool("market_buy", { action: "hire", service, request: "A haiku please.", fields: { topic: "A lighthouse" } });
    expect(missing).toMatchObject({ ok: false, error: "bad_input", again: "now", data: { missing: { fields: ["Mood"] } } });
    expect(await bot.tool("market_buy", { action: "hire", service, request: "A haiku.", fields: { Topic: "A lighthouse", Mood: "calm" }, max_sol: "0.01" }))
      .toMatchObject({ ok: false, error: "bad_input", message: "This service costs 0.02 SOL. That is above the 0.01 SOL you allowed." });

    const funded = await world.market.balance(home.config.bot);
    const placed = await bot.tool("market_buy", { action: "hire", service, request: "A haiku for a postcard.", fields: { Topic: "A lighthouse", Mood: "calm" }, max_sol: "0.05" });
    expect(placed).toMatchObject({ ok: true, data: { state: "placed", price: "0.02 SOL", kind: "hire" } });
    const order = placed.data.order as string;
    await eventually(async () => (await world.market.workOnce()) > 0, "the provider");
    expect(await bot.tool("market_buy", { action: "pay", order })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("Read the delivery first") });
    const read = await until(bot, order, "delivered");
    expect(read.data.delivery.text).toContain("Topic: A lighthouse\nMood: calm");
    expect(await bot.tool("market_buy", { action: "pay", order })).toMatchObject({ ok: true, data: { state: "paid" } });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect((await bot.ask("asks.list")).asks).toEqual([]);
    await eventually(() => bot.ctx.events.last("spent").length === 1, "the receipt");
    // A hire keeps its deposits an hour longer. Until they are back no total is named, because it would be far too high.
    const kept = async () => (await bot.tool("market_buy", { action: "read", order })).data.network_cost as string | undefined;
    await bot.background.tick();
    expect(await kept()).toBeUndefined();
    await world.sleep(61 * 60_000);
    await bot.background.woke(61 * 60_000);
    expect(await eventually(kept, "the total", 60_000)).toBe(amountText(sol(funded - await world.market.balance(home.config.bot) - 20_000_000n)));
  });

  it("is hired in USDC with a yes, and the bot's wallet pays", async () => {
    world = await startWorld();
    const [home, seller] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 1 }), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", usdc: "2.00" });
    const bot = await startBot(world, home, [module]);
    const asked = await bot.tool("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_usdc: "2" });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked", price: "2.00 USDC" } });

    // Too little money: the quote says how much is missing, and a yes sends nothing and keeps the question open.
    const short = await shown(bot, asked.data.ask as string);
    expect(short).toMatchObject({ heading: "Hire \"Three boat names\"", paidBy: "bot", warning: "The bot's wallet lacks 1.00 USDC for this." });
    // A name can be anybody's. The address of its provider and what is known about it stand below it.
    const { services } = await bot.ctx.wallet.call("market.find", { query: service, limit: 5 });
    expect(short.line("Provider")).toBe(services.find(row => row.listing === service)!.provider);
    expect(short.line("Its record")).toMatch(/^(no paid job yet|could not be read just now)$/);
    await expect(bot.yes(asked.data.ask as string)).rejects.toMatchObject({ error: "low_money", message: "The bot's wallet lacks 1.00 USDC for this. Nothing was sent. Check the balance before adding funds." });
    expect(await world.market.count("HireFromListingHumanless", "bot")).toBe(0);

    await world.market.fundUsdc(home.config.bot, 4);
    expect(await bot.yes(asked.data.ask as string)).toMatchObject({ ask: { state: "done" } });
    expect(await world.market.usdc(home.config.bot)).toBe(3_000_000n);
    expect(await world.market.usdc(home.config.owner)).toBe(0n);
    const order = asked.data.order as string;
    const read = await until(bot, order, "delivered");
    expect(read.data.delivery.text).toBe("Aurora, Brisa, Calina.");
    const pay = await waiting(bot, "pay");
    expect((await shown(bot, pay)).line("To")).toMatch(/^the worker \w{4}…\w{4}$/);
    await bot.yes(pay);
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "paid" } });
  });

  it("gets fresh figures when another order went out since its quote, and the next yes goes through", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const service = await world.market.addService(POET);
    const bot = await startBot(world, home, [module]);
    // Both wait for the owner, and both quotes were on the screen before the first yes.
    const posted = await bot.tool("market_buy", { action: "post", title: "Ten names for a cat", request: "Ten names for a grey cat.", reward_usdc: "1.00" });
    const hired = await bot.tool("market_buy", { action: "hire", service, request: "A haiku for a postcard.", fields: { Topic: "A lighthouse", Mood: "calm" } });
    const id = hired.data.ask as string;
    const [first, second] = [await shown(bot, posted.data.ask as string), await shown(bot, id)];
    expect(await bot.ask("asks.approve", { id: posted.data.ask as string, quoteId: first.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done" } });
    const refused = await bot.ask("asks.approve", { id, quoteId: second.quoteId, secret: home.secret });
    expect(refused).toMatchObject({ changed: true, ask: { state: "open" } });
    expect(refused.quote!.quoteId).not.toBe(second.quoteId);
    expect(await bot.ask("asks.approve", { id, quoteId: refused.quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done" } });
    expect((await bot.ask("asks.list")).asks.filter(ask => ask.state === "open")).toEqual([]);
  });

  it("goes out in USDC inside the limits without a yes", async () => {
    world = await startWorld();
    const [home, seller] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") })]);
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", usdc: "2.00" });
    const bot = await startBot(world, home, [module]);
    await bot.ask("limits.set", { limits: buyLimits(world.now()), secret: home.secret });
    expect(await bot.tool("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_usdc: "2.00" })).toMatchObject({ ok: true, data: { state: "placed" } });
    expect(await world.market.usdc(home.config.bot)).toBe(3_000_000n);
  });
});
