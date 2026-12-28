/** A service of the bot from the proposal to the end, with the genuine wallet service on a local chain. */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BotModule, Quote } from "../contract.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { module as work } from "../work/module.js";
import { status } from "../status/module.js";
import { module as sell } from "./module.js";

let world: World;
let leave: (() => void)[] = [];
afterEach(async () => { await gone(); await stopBots(); await world?.close(); }, 40_000);

/** A bot's market_work that waits until the test ends the call. */
const waits: BotModule = { name: "work", tools: [{ name: "market_work", description: "", readOnly: false, input: { action: z.string() },
  run: () => new Promise(resolve => { leave.push(() => resolve({ ok: true, text: "Nothing yet." })); }) }] };
const here = (bot: RunningBot) => void bot.tool("market_work", { action: "next" });
const gone = async () => { leave.splice(0).forEach(end => end()); await new Promise(resolve => setTimeout(resolve, 50)); };

const TEA = { name: "Tea Lines", summary: "Two friendly lines about the tea you name.", price_usdc: "2.00", needs: ["The tea"], gives: ["Two lines of text"] };
const sells = async (bot: RunningBot, args: Record<string, unknown>) => {
  const answer = await bot.tool("market_sell", args);
  if (!answer.ok) throw new Error(`${answer.error}: ${answer.message}`);
  return answer;
};
const service = async (bot: RunningBot) => (await sells(bot, { action: "list" })).data.services[0] as { service: string; state: string; why?: string } | undefined;
const stateIs = async (bot: RunningBot, state: string, limitMs = 30_000) => {
  let seen: unknown;
  await eventually(async () => (seen = (await service(bot))?.state) === state, "the service to be " + state, limitMs).catch(error => { throw new Error(`${error.message} It is ${seen}.`); });
};
/** What a buyer finds when it looks for the service. */
const found = async (buyer: Party) => (await buyer.owner.call("market.find", { query: TEA.name })).services.find(row => row.name === TEA.name);
const offOffer = (buyer: Party, limitMs = 40_000) => eventually(async () => !await found(buyer), "the service to be off offer", limitMs);

async function start(modules: BotModule[] = [sell, waits], { usdc = 5, bare = false } = {}): Promise<{ bot: RunningBot; home: BotHome; buyer: Party }> {
  world = await startWorld();
  const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), world.enrolledHome({ sol: 1, usdc }, { bare })]);
  // A wallet as in AgenC Desktop pays services in USDC from its main balance.
  await world.market.fundUsdc(buyer.main, 50);
  const bot = await startBot(world, home, modules);
  await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
  return { bot, home, buyer };
}
/** Offered with a yes and on offer, while a bot waits. */
async function live(bot: RunningBot): Promise<string> {
  const { data } = await sells(bot, { action: "offer", ...TEA });
  expect((await bot.yes(data.ask)).ask).toMatchObject({ state: "done" });
  here(bot);
  await stateIs(bot, "live", 60_000);
  return (await service(bot))!.service;
}

/** A bot that waits for orders as its instructions say: one long call after the other, until it has a job. */
async function untilOrdered(bot: RunningBot, limitMs = 90_000) {
  for (const end = performance.now() + limitMs; performance.now() < end;) {
    const answer = await bot.tool("market_work", { action: "next", wait_seconds: 45 });
    if (!answer.ok) throw new Error(`${answer.error}: ${answer.message}`);
    if (answer.data.state !== "nothing") return answer;
  }
  throw new Error("No order came.");
}

describe.skipIf(worldMissing)("a service of the bot", () => {
  it("uses the local market minimum and refuses one micro-USDC less before asking the owner", async () => {
    const { bot, buyer } = await start();
    const refusal = await bot.tool("market_sell", { action: "offer", ...TEA, price_usdc: "0.999999" });
    expect(refusal).toMatchObject({ ok: false, error: "bad_input",
      message: "The minimum service price is 1.00 USDC. Raise the price by 0.000001 USDC." });
    expect((await bot.ask("asks.list", {}) as { asks: unknown[] }).asks).toEqual([]);
    const { data } = await sells(bot, { action: "offer", ...TEA, price_usdc: "1.00" });
    const { quote } = await bot.ask("asks.quote", { id: data.ask }) as { quote: Quote };
    expect(quote.lines).toContainEqual({ label: "Minimum service price", value: "1.00 USDC" });
    expect(await found(buyer)).toBeUndefined();
  }, 120_000);

  it("is ordered while the bot waits, done, paid once, and on offer again", async () => {
    const { bot, home, buyer } = await start([sell, work]);
    const before = await world.market.usdc(home.config.bot);
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const order = untilOrdered(bot);
    order.catch(() => {});
    await stateIs(bot, "live", 60_000);
    const { listing } = (await found(buyer))!;
    const job = await buyer.hire(listing, "Green tea, please.");
    const got = await order;
    // The order has only the buyer's words. A conversation that never read the service hears what it promises.
    expect(got.data).toMatchObject({ state: "yours", title: "Tea Lines", text: "Green tea, please.", service: { name: "Tea Lines", summary: TEA.summary, gives: TEA.gives } });
    expect(got.text).toContain("It is an order for your own service, so hand in exactly what data.service promises.");
    await stateIs(bot, "away");
    expect(await service(bot)).toMatchObject({ why: "busy" });
    expect(await bot.tool("market_work", { action: "deliver", job: got.data.job, text: "Green tea wakes the morning.\nIt asks for nothing but water." }))
      .toMatchObject({ ok: true, data: { state: "sent" } });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    const paid = await eventually(async () => bot.ctx.events.last("paid")[0], "the payment", 10_000);
    expect(paid).toMatchObject({ job: got.data.job, title: "Tea Lines", from: "service", amount: { asset: "USDC", units: "1900000" } });
    expect(await world.market.usdc(home.config.bot)).toBe(before + 1_900_000n);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await world.market.count(step, "bot")).toBe(1);
    expect(await world.market.count("AcceptTaskResult", "buyer")).toBe(1);
    void bot.tool("market_work", { action: "next", wait_seconds: 5 });
    await stateIs(bot, "live");
  }, 180_000);


  it("is on offer again while the buyer of the last order still looks at it, with one deposit in the wallet", async () => {
    const { bot, home, buyer } = await start([sell, work], { usdc: 0.3 });
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const wait = () => { const order = untilOrdered(bot); order.catch(() => {}); return order; };
    const first = wait();
    await stateIs(bot, "live", 60_000);
    const { listing } = (await found(buyer))!;
    await buyer.hire(listing, "Green tea, please.");
    expect(await bot.tool("market_work", { action: "deliver", job: (await first).data.job, text: "Green tea wakes the morning." })).toMatchObject({ ok: true });
    const second = wait();
    await stateIs(bot, "live");
    await eventually(() => found(buyer), "the service to be found again");
    await buyer.hire(listing, "Black tea, please.");
    expect((await second).data).toMatchObject({ state: "yours", text: "Black tea, please." });
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(2);
    expect(await world.market.count("AcceptTaskResult", "buyer")).toBe(0);
    expect(await world.market.usdc(home.config.bot)).toBe(0n);
  }, 180_000);

  it("waits for orders and takes no other job, also when one fits the limits", async () => {
    const { bot, buyer } = await start([sell, work]);
    const other = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const wait = () => bot.tool("market_work", { action: "wait", wait_seconds: 20 }), first = wait();
    await stateIs(bot, "live");
    expect(await first).toMatchObject({ ok: true, data: { state: "nothing" }, text: expect.stringMatching(/^No order came\. The bot's service is on offer only while a call of wait or next runs\. Call wait again now\. /) });
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(0);
    const second = wait(), { listing } = (await eventually(() => found(buyer), "the service"))!;
    // The order comes in the middle of the call. The last look of the wait sees it, no other call has to.
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await buyer.hire(listing, "Green tea, please.");
    expect(await second).toMatchObject({ ok: true, data: { state: "yours", text: "Green tea, please." } });
    expect(await bot.tool("market_work", { action: "deliver", text: "Green tea wakes the morning." })).toMatchObject({ ok: true, text: expect.stringContaining(" Do not answer the person yet. Call market_work with action wait now, the next order comes there. ") });
    // Another conversation that waits hears of the order that is done, or it tells its person that nobody ordered.
    expect(await bot.tool("market_work", { action: "wait", wait_seconds: 5 }, "another chat")).toMatchObject({ ok: true, data: { state: "nothing" },
      text: expect.stringMatching(/^An order for "Tea Lines" was done and handed in, .+\. The buyer looks at it now\. No other order came\. The bot's service is on offer /) });
    // Whoever wants other work gets it: the same job, by a search.
    expect(await bot.tool("market_work", { action: "next", wait_seconds: 20 })).toMatchObject({ ok: true, data: { state: "yours", task: other.task } });
  }, 120_000);

  it("tells the next conversation of an order that came in the last seconds on offer, when nobody waited any more", async () => {
    const { bot, buyer } = await start([sell, work, status]);
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const wait = bot.tool("market_work", { action: "wait", wait_seconds: 10 });
    await stateIs(bot, "live");
    const { listing } = (await eventually(() => found(buyer), "the service"))!;
    expect(await wait).toMatchObject({ ok: true, data: { state: "nothing" } });
    // The bot answers its person now, and the service goes off offer some seconds later. This buyer was faster.
    const job = await buyer.hire(listing, "White tea, please.");
    await offOffer(buyer);
    for (const routine of [true, false]) expect(await bot.tool("market_status", { routine }, routine ? "run" : "chat"))
      .toMatchObject({ text: expect.stringContaining(`An order for "Tea Lines" waits, its buyer has paid. That is work in hand, so do it before you answer: call market_work with action take and task ${job.task}.`), data: { order_waits: job.task } });
    const got = await bot.tool("market_work", { action: "take", task: job.task }, "chat");
    expect(got.data).toMatchObject({ state: "yours", text: "White tea, please." });
    expect(await bot.tool("market_work", { action: "deliver", job: got.data.job, text: "White tea is patient." }, "chat")).toMatchObject({ ok: true, data: { state: "sent" } });
    // Nobody can order any more, so nobody has to look again.
    const after = await bot.tool("market_status", {}, "chat");
    expect(after.data).not.toHaveProperty("order_waits");
    expect((await buyer.approve(job.id)).status).toBe("paid");
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  }, 180_000);

  it("ends a wait at once and says why when no order can come, and never asks for the registration by it", async () => {
    const { bot, home } = await start([sell, work], { bare: true });
    const wait = async (why: RegExp) => {
      const begun = performance.now();
      expect(await bot.tool("market_work", { action: "wait" })).toMatchObject({ ok: true, data: { state: "nothing" }, text: expect.stringMatching(why) });
      // A wait that is good for something takes 34 seconds and more.
      expect(performance.now() - begun).toBeLessThan(20_000);
    };
    // Nobody ever said yes to paid work or to a service.
    await wait(/^The bot offers no service, so no order can come\.$/);
    expect(bot.ctx.asks.list()).toEqual([]);
    // The yes to a service brings the registration, and a wait right after it is no wait for nothing.
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const first = bot.tool("market_work", { action: "wait" });
    await stateIs(bot, "live", 40_000);
    expect(await first).toMatchObject({ ok: true, text: expect.stringMatching(/^No order came\. /) });
    await bot.ask("limits.off");
    await stateIs(bot, "away");
    await wait(/^"Tea Lines" for 2\.00 USDC is off offer for now\. No limits are set, so the bot may not take orders alone\. /);
    await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    await sells(bot, { action: "pause" });
    await wait(/^"Tea Lines" for 2\.00 USDC is off offer\.$/);
    expect(bot.ctx.asks.list("open")).toEqual([]);
  }, 180_000);

  it("goes on as a wait for orders while the network has not confirmed the order that was taken", async () => {
    const { bot, buyer } = await start([sell, work]);
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const wait = () => bot.tool("market_work", { action: "wait" }), first = wait();
    await stateIs(bot, "live");
    await world.market.finalize(false);
    await buyer.hire((await eventually(() => found(buyer), "the service"))!.listing, "Green tea, please.");
    const said = await first;
    // On a slow computer the answer names the job. Neither is a search for another one.
    expect(said).toMatchObject({ ok: true, data: { state: "taking" }, text: expect.stringMatching(/ Call market_work with action (?:wait|read and job job-[0-9a-f]+) again now[.,]/) });
    await world.market.finalize(true);
    expect(await wait()).toMatchObject({ ok: true, data: { state: "yours", job: said.data.job, text: "Green tea, please." } });
  }, 150_000);

  /** Offered, and ordered by one after the other while somebody waits who takes nothing yet. */
  async function ordered(bot: RunningBot, orders: [Party, string][]): Promise<{ listing: string; jobs: string[] }> {
    expect((await bot.yes((await sells(bot, { action: "offer", ...TEA })).data.ask)).ask).toMatchObject({ state: "done" });
    const waited = bot.ctx.presence.here();
    await stateIs(bot, "live", 40_000);
    const { listing } = (await found(orders[0]![0]))!;
    const jobs: string[] = [];
    for (const [who, words] of orders) {
      jobs.push((await who.hire(listing, words)).id);
      // The marketplace counts time in seconds.
      await new Promise(resolve => setTimeout(resolve, 1_100));
    }
    waited();
    return { listing, jobs };
  }
  /** With enough for two orders in its main balance, as AgenC Desktop pays them. */
  const anotherBuyer = async (name: string) => {
    const party = await world.party(name, { sol: 1 });
    await world.market.fundUsdc(party.main, 5);
    return party;
  };
  const left = async (bot: RunningBot) => { const view = await bot.ctx.limits(); return { jobs: view.left!.jobs, riskCents: view.left!.riskCents }; };

  it("does three orders one by one while nobody pays, takes no fourth, and is paid for each by itself after the review time", async () => {
    const { bot, home, buyer } = await start([sell, work], { usdc: 0.3 });
    const [second, third, fourth] = await Promise.all(["second", "third", "fourth"].map(anotherBuyer)) as [Party, Party, Party];
    await bot.ask("limits.set", { limits: { ...sampleLimits(world.now()), until: world.now() + 3 * 86_400_000 }, secret: home.secret });
    const texts = ["Red tea, please.", "Black tea, please.", "Green tea, please."];
    const { listing, jobs } = await ordered(bot, [[buyer, texts[0]!], [second, texts[1]!], [third, texts[2]!]]);
    /** What a fourth buyer reads who has the service in front of it. */
    const refused = () => fourth.agent.call("market.hire", { agentId: fourth.agentId, listing, request: "White tea, please.", idempotencyKey: String(world.now()) }).then(() => "", (error: Error) => error.message);
    const full = expect.stringMatching(/^That service takes 3 jobs at a time and is doing that many now\./);
    expect(await found(fourth)).toBeUndefined();
    expect(await refused()).toEqual(full);

    // Who ordered first is served first.
    for (const [before, text] of texts.entries()) {
      const at = before + 1, got = await untilOrdered(bot);
      expect(got.data).toMatchObject({ state: "yours", title: "Tea Lines", text });
      // One deposit is out, never two, and one more job of the limits is used.
      expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(at);
      expect(await world.market.usdc(home.config.bot)).toBe(0n);
      expect(await left(bot)).toEqual({ jobs: 5 - at, riskCents: 470 });
      // The next one is there already. After the third nothing more can come.
      expect(await bot.tool("market_work", { action: "deliver", job: got.data.job, text: `Two lines. ${text}` })).toMatchObject({ ok: true, data: { state: "sent" }, text: expect.stringMatching(at < 3
        ? / Another order is here, its buyer has paid\. That is work in hand, so do it before you answer: call market_work with action wait now, it takes that order\.$/
        : / All 3 orders it takes at a time are open\. A new buyer can order only after one of them is paid, so waiting brings nothing until then\. Tell the person this, and not that you wait for orders\./) });
      expect(await world.market.usdc(home.config.bot)).toBe(300_000n);
      expect(await left(bot)).toEqual({ jobs: 5 - at, riskCents: 500 });
    }

    // A wait for orders says that it is good for nothing now.
    expect(await bot.tool("market_work", { action: "wait" })).toMatchObject({ ok: true, data: { state: "nothing" }, text: expect.stringContaining("All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.") });
    // The bot waits again. Nobody paid yet, so there is no place for a fourth.
    const next = untilOrdered(bot, 240_000);
    next.catch(() => {});
    await stateIs(bot, "live");
    expect((await sells(bot, { action: "list" })).text).toContain("All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.");
    expect(await found(fourth)).toBeUndefined();
    expect(await refused()).toEqual(full);

    await world.sleep(25 * 3_600_000);
    await eventually(async () => bot.ctx.events.last("paid").length === 3, "the three payments", 60_000);
    expect(await world.market.usdc(home.config.bot)).toBe(300_000n + 3n * 1_900_000n);
    for (const [at, who] of [buyer, second, third].entries()) await eventually(async () => (await who.job(jobs[at]!)).status === "paid", "the buyer to know it");
    expect(await world.market.count("AcceptTaskResult")).toBe(0);

    await eventually(() => found(fourth), "a free place", 60_000);
    await fourth.hire(listing, "White tea, please.");
    expect((await next).data).toMatchObject({ state: "yours", text: "White tea, please." });
    expect(await left(bot)).toEqual({ jobs: 1, riskCents: 470 });
  }, 300_000);

  it.each([
    ["are used up", 0, "The number of jobs in the limits is used up."],
    ["are over", 41, "The limits are used up or over, so no order can be taken."],
  ])("leaves the two orders that wait alone when the limits %s, and their buyer has the price back when their time is over", async (_, minutes, says) => {
    const { bot, home, buyer } = await start([sell, work], { usdc: 0.3 });
    const second = await anotherBuyer("second");
    const { work: allowed } = sampleLimits(0);
    await bot.ask("limits.set", { limits: sampleLimits(world.now(), minutes ? { until: world.now() + 40 * 60_000 } : { work: { ...allowed!, jobs: 1 } }), secret: home.secret });
    const money = await world.market.usdc(second.main);
    const { jobs: [, ...waiting] } = await ordered(bot, [[buyer, "Black tea, please."], [second, "Green tea, please."], [second, "Red tea, please."]]);
    const got = await untilOrdered(bot);
    expect(got.data.text).toBe("Black tea, please.");
    // Nobody is sent to an order that the limits do not let the bot take.
    expect(await bot.tool("market_work", { action: "deliver", job: got.data.job, text: "Black tea keeps the night awake." })).toMatchObject({ ok: true, text: expect.stringContaining(minutes ? " Another order is here" : ` ${says} An order that came meanwhile is not taken. `) });
    if (minutes) await world.sleep(minutes * 60_000);

    expect(await bot.tool("market_work", { action: "next", wait_seconds: 5 })).toMatchObject({ ok: false, error: "off" });
    await stateIs(bot, "away");
    expect((await sells(bot, { action: "list" })).text).toContain(`${says} An order that came meanwhile is not taken. It can be, once that is put right. Else its buyer gets the price back when its time is over.`);
    // Nothing says that the bot works on them, neither here nor to their buyer.
    expect((await bot.ctx.status()).jobs).toMatchObject([{ job: got.data.job, busy: false }]);
    for (const id of waiting) expect(await second.job(id)).toMatchObject({ status: "waiting", statusText: expect.stringMatching(/^Waiting for the provider to start\. If nobody does, the job is cancelled and the price comes back /) });

    await world.sleep((65 - minutes) * 60_000);
    for (const id of waiting) await eventually(async () => (await second.job(id)).status === "refunded", "the price to come back", 120_000);
    expect(await world.market.usdc(second.main)).toBe(money);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  }, 240_000);

  it("takes an order that waited once the owner sets new limits", async () => {
    const { bot, home, buyer } = await start([sell, work], { usdc: 0.3 });
    const { work: allowed } = sampleLimits(0);
    await bot.ask("limits.set", { limits: sampleLimits(world.now(), { work: { ...allowed!, jobs: 1 } }), secret: home.secret });
    await ordered(bot, [[buyer, "Black tea, please."], [buyer, "Green tea, please."]]);
    const first = await untilOrdered(bot);
    expect(await bot.tool("market_work", { action: "deliver", job: first.data.job, text: "Black tea keeps the night awake." })).toMatchObject({ ok: true });
    expect(await bot.tool("market_work", { action: "next", wait_seconds: 5 })).toMatchObject({ ok: false, error: "off" });
    await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    expect((await untilOrdered(bot)).data).toMatchObject({ state: "yours", text: "Green tea, please." });
  }, 180_000);

  /** Offered to stay on offer, live without anybody there. */
  async function staysOn(bot: RunningBot): Promise<void> {
    const { data } = await sells(bot, { action: "offer", ...TEA, delivery_hours: 4, stays_on: true });
    expect((await bot.yes(data.ask)).ask).toMatchObject({ state: "done", outcome: expect.stringContaining("The service stays on offer, also while the computer sleeps.") });
    await stateIs(bot, "live", 60_000);
  }

  it("stays on offer for three hours with nobody there when the owner chose it, and an order of that time is done and paid", async () => {
    const { bot, home, buyer } = await start([sell, work, status]);
    const before = await world.market.usdc(home.config.bot);
    await staysOn(bot);
    const { data } = await sells(bot, { action: "list" });
    expect(data.routines).toMatchObject([{ when: expect.stringMatching(/^Watch the web page https:\/\/api\.agenc\.ag\/api\/explorer\/listings\?provider=[1-9A-HJ-NP-Za-km-z]{32,44}$/) }, { when: "Every 2 hours" }]);
    await world.sleep(3_600_000);
    // The wallet service is stopped in the middle. The next one leaves the service where it is: nothing is sent, and a buyer always finds it.
    const changes = await world.market.count("SetServiceListingState", "bot"), starts = () => bot.ctx.events.last("run", 50).filter(event => event.what === "wallet_up").length, first = starts();
    await world.killWallet(home.paths);
    await eventually(async () => starts() > first, "the next wallet service", 40_000);
    await stateIs(bot, "live", 40_000);
    await new Promise(resolve => setTimeout(resolve, 3_000));
    expect(await world.market.count("SetServiceListingState", "bot")).toBe(changes);
    const job = await buyer.hire((await found(buyer))!.listing, "Black tea, please.");
    await world.sleep(2 * 3_600_000);
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(await world.market.count("SetServiceListingState", "bot")).toBe(changes);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(0);

    // A routine wakes the bot. The status names the order, and the bot takes exactly that one, with the time that is left. It asks
    // for the balance once, although two parts of it want to know it, and for orders alone.
    await world.market.calls();
    const seen = await bot.tool("market_status", { routine: true }), asked = new Map(await world.market.calls());
    expect([asked.get("getProgramAccounts"), asked.get("getBalances") ?? asked.get("readRawAccounts")]).toEqual([1, 1]);
    // That was a look for orders.
    expect((await sells(bot, { action: "list" })).text).toMatch(/\nSomebody looked for orders last: .+ UTC\.$/);
    expect(seen).toMatchObject({ text: expect.stringMatching(new RegExp(`^An order for "Tea Lines" waits, its buyer has paid\\. .*call market_work with action take and task ${job.task}\\.`)), data: { order_waits: job.task } });
    const takenAt = world.now();
    const got = await bot.tool("market_work", { action: "take", task: seen.data.order_waits });
    expect(got.data).toMatchObject({ state: "yours", title: "Tea Lines", text: "Black tea, please." });
    expect(got.data.minutes_left).toBeGreaterThan(30);
    expect((await bot.tool("market_status")).data).not.toHaveProperty("order_waits");
    expect(await bot.tool("market_work", { action: "deliver", job: got.data.job, text: "Black tea keeps the night awake." })).toMatchObject({ ok: true });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await eventually(async () => bot.ctx.events.last("paid")[0], "the payment", 10_000);
    expect(await world.market.usdc(home.config.bot)).toBe(before + 1_900_000n);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
    // Nothing waits any more, and the status has looked for that just now.
    const after = await bot.tool("market_status", { routine: true });
    expect(after.data).not.toHaveProperty("order_waits");
    // The next order comes before a listener from a named take would have expired.
    const changesBefore = await world.market.count("SetServiceListingState", "bot");
    const second = await buyer.hire((await found(buyer))!.listing, "Green tea, please.");
    expect(second.task).not.toBe(job.task);
    const fresh = await eventually(async () => {
      const row = await bot.tool("market_status", { routine: true }, "second");
      return row.ok && row.data?.order_waits === second.task && row;
    }, "the new order before the two minute mark", 20_000);
    expect(fresh.data.order_waits).toBe(second.task);
    expect(fresh.text).toContain(`call market_work with action take and task ${second.task}.`);
    expect(world.now() - takenAt).toBeLessThan(120_000);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
    expect(await world.market.count("SetServiceListingState", "bot")).toBe(changesBefore);
    expect((await buyer.owner.call("jobs.refund", { jobId: second.id })).job.status).toBe("refunded");

    await bot.tool("market_work", { action: "next", wait_seconds: 1 });
    expect((await bot.ask("status")).services[0]).not.toHaveProperty("look");
  }, 240_000);

  // With the genuine wallet service and nothing in between: what is held is what a take would put down.
  it.each(["gone", "gone, only services allowed", "gone, limits switched off", "still there"])("a routine takes the order it was sent to and no other job (the order is %s)", async mode => {
    const { bot, home, buyer } = await start([sell, work, status], { bare: true });
    if (mode.includes("only services")) await bot.ask("limits.set", { limits: { ...sampleLimits(world.now()), work: { ...sampleLimits(world.now()).work!, kinds: ["service"] } }, secret: home.secret });
    await staysOn(bot);
    const order = await buyer.hire((await found(buyer))!.listing, "Black tea, please.");
    // Posted for anybody, and good enough for the limits.
    const other = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const seen = await eventually(async () => { const now = await bot.tool("market_status", { routine: true }, "run"); return now.data?.order_waits && now; }, "the order", 40_000);
    expect(seen.data.order_waits).toBe(order.task);
    expect(seen.text).toContain(`call market_work with action take and task ${order.task}.`);
    expect(seen.text).not.toContain("action next");
    if (mode !== "still there") expect((await buyer.owner.call("jobs.refund", { jobId: order.id })).job.status).toBe("refunded");
    if (mode.includes("switched off")) await bot.ask("limits.off");
    const before = await world.market.usdc(home.config.bot);
    const got = await bot.tool("market_work", { action: "take", task: seen.data.order_waits }, "run");
    const [claims, held] = [await world.market.count("ClaimTaskWithJobSpec", "bot"), before - await world.market.usdc(home.config.bot)];
    if (mode === "still there") {
      expect(got).toMatchObject({ ok: true, data: { state: "yours", task: order.task } });
      expect({ claims, held }).toEqual({ claims: 1, held: 300_000n });
      return;
    }
    expect(got).toMatchObject({ ok: false, error: "gone" });
    expect({ claims, held }).toEqual({ claims: 0, held: 0n });
    // A person who wants that other work gets it, inside the same limits.
    if (mode === "gone") expect(await bot.tool("market_work", { action: "take", task: other.task }, "person")).toMatchObject({ ok: true, data: { state: "yours", task: other.task } });
  }, 240_000);

  it("takes nothing when the limits ended during the sleep, and nobody loses anything", async () => {
    const { bot, home, buyer } = await start([sell, work]);
    await bot.ask("limits.set", { limits: { ...sampleLimits(world.now()), until: world.now() + 2 * 3_600_000 }, secret: home.secret });
    await staysOn(bot);
    const [mine, theirs] = [await world.market.usdc(home.config.bot), await world.market.usdc(buyer.main)];
    const job = await buyer.hire((await found(buyer))!.listing, "Red tea, please.");
    await world.sleep(3 * 3_600_000);
    await offOffer(buyer);
    await stateIs(bot, "away");
    expect((await sells(bot, { action: "list" })).text).toContain("The limits are used up or over, so no order can be taken. An order that came meanwhile is not taken. " +
      "It can be, once that is put right. Else its buyer gets the price back when its time is over.");
    expect(await bot.tool("market_work", { action: "next" })).toMatchObject({ ok: false, error: "off" });
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(0);
    expect(await world.market.usdc(home.config.bot)).toBe(mine);
    await world.sleep(65 * 60_000);
    await eventually(async () => (await buyer.job(job.id)).status === "refunded", "the price to come back", 120_000);
    expect(await world.market.usdc(buyer.main)).toBe(theirs);
  }, 240_000);

  it.each([["a run of a routine", { routine: true }], ["a question of the person", {}]] as const)("is left alone by %s about the status, and no other job is taken for it", async (_who, input) => {
    const { bot, buyer } = await start([sell, work, status], { bare: true });
    const { data } = await sells(bot, { action: "offer", ...TEA });
    expect((await bot.yes(data.ask)).ask).toMatchObject({ state: "done" });
    await stateIs(bot, "away");
    const open = await buyer.post({ request: "Name a bird.", usdc: "1.00" });
    const seen = await bot.tool("market_status", input, "one-chat");
    expect(seen).toMatchObject({ ok: true, data: { services: [{ waits: true, text: expect.stringContaining("No bot waits for orders.") }] } });
    // The connector hands the data to the bot as text too.
    expect(JSON.stringify(seen)).not.toContain("action next");
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(0);
    // Whoever looks for work still finds it, in the same conversation.
    expect(await bot.tool("market_work", { action: "next" }, "one-chat")).toMatchObject({ ok: true, data: { state: "yours", task: open.task } });
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  }, 120_000);

  it("does not turn a named change into a search for a different job", async () => {
    const { bot, home, buyer } = await start([sell, work, status], { bare: true });
    await staysOn(bot);
    const id = (await service(bot))!.service;
    const job = await buyer.post({ request: "Name a bird.", usdc: "1.00" });
    const before = await world.market.usdc(home.config.bot);
    const result = await sells(bot, { action: "change", service: id, stays_on: false });
    expect(result.data.service).toBe(id);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(0);
    const prompted = /market_work with action next/i.test(result.text);
    if (prompted) await bot.tool("market_work", { action: "next", wait_seconds: 2 });
    const claims = await world.market.count("ClaimTaskWithJobSpec","bot");
    const held = before-await world.market.usdc(home.config.bot);
    expect({prompted,claims,held}).toEqual({prompted:false,claims:0,held:0n});
    expect(await bot.tool("market_work",{action:"next",wait_seconds:2})).toMatchObject({ok:true,data:{task:job.task}});
  }, 120_000);

  it("keeps the existing service available after a request for a different one", async () => {
    const { bot } = await start([sell, work, status], { bare: true });
    await staysOn(bot);
    const id = (await service(bot))!.service;
    const second = await bot.tool("market_sell", { action: "offer", ...TEA, name: "Ink Lines", delivery_hours: 4, stays_on: true });
    expect(second).toMatchObject({ok:false, error:"bad_input"});
    if (second.ok) throw new Error("expected a refusal");
    const redirected = second.message.includes("action change with stays_on false");
    const first = (await sells(bot, { action:"list" })).data.services[0];
    expect(first).toMatchObject({service:id,stays_on:true});
    if (redirected) await sells(bot, { action: "change", stays_on: false });
    const current = (await sells(bot, { action:"list" })).data.services[0];
    expect(current).toMatchObject({service:id,stays_on:true});
    expect(redirected).toBe(false);
  }, 120_000);

  it("is offered with a yes and is there only while a bot waits", async () => {
    const { bot, home, buyer } = await start();
    const { data } = await sells(bot, { action: "offer", ...TEA });
    const { quote } = await bot.ask("asks.quote", { id: data.ask }) as { quote: Quote };
    // The bot's wallet pays for its place, and only what the quote says.
    const before = await world.market.balance(home.config.bot);
    expect((await bot.yes(data.ask)).ask).toMatchObject({ state: "done", outcome: "The service is on offer only while your bot waits for orders.", next: "Write to your bot now: Wait for orders." });
    expect(await service(bot)).toMatchObject({ state: "away", why: "nobody" });
    expect(await found(buyer)).toBeUndefined();

    here(bot);
    await stateIs(bot, "live", 60_000);
    expect(await found(buyer)).toMatchObject({ summary: TEA.summary, inputs: TEA.needs, outputs: TEA.gives, price: { units: "2000000" } });
    const paid = before - await world.market.balance(home.config.bot);
    expect(paid).toBeGreaterThan(0n);
    expect(paid).toBeLessThanOrEqual(BigInt(quote.costs[0]!.units));

    await gone();
    await world.sleep(21_000);
    await offOffer(buyer);
    expect(await service(bot)).toMatchObject({ state: "away", why: "nobody" });
    here(bot);
    await stateIs(bot, "live");
    expect(await found(buyer)).toBeDefined();
    expect(await world.market.count("CreateServiceListing", "bot")).toBe(1);
  }, 120_000);

  it("is paused at once, and put back, changed and taken off for good only with a yes", async () => {
    const { bot, buyer } = await start();
    const id = await live(bot);
    expect(await sells(bot, { action: "pause", service: id })).toMatchObject({ data: { state: "paused" } });
    expect(await found(buyer)).toBeUndefined();
    await bot.yes((await sells(bot, { action: "resume" })).data.ask);
    await stateIs(bot, "live");

    const change = await sells(bot, { action: "change", price_usdc: "3.50", summary: "Three lines about the tea you name." });
    expect(await found(buyer)).toMatchObject({ price: { units: "2000000" } });
    await bot.yes(change.data.ask);
    await eventually(async () => (await found(buyer))?.price.units === "3500000", "the new price", 40_000);
    expect(await found(buyer)).toMatchObject({ summary: "Three lines about the tea you name." });

    const end = await bot.yes((await sells(bot, { action: "retire" })).data.ask);
    expect(end.ask).toMatchObject({ state: "done", outcome: "It is off the marketplace for good." });
    expect(await found(buyer)).toBeUndefined();
    expect(await service(bot)).toBeUndefined();
    expect(await world.market.count("CreateServiceListing", "bot")).toBe(1);
  }, 120_000);

  it("is offered once when the answer to the yes was lost, or the wallet service was killed right after it", async () => {
    const { bot, home, buyer } = await start();
    await world.market.loseAnswers(3);
    const { data } = await sells(bot, { action: "offer", ...TEA });
    await bot.yes(data.ask);
    await world.killWallet(home.paths);
    here(bot);
    await eventually(async () => (await bot.ask("status")).ready, "the wallet service again", 40_000);
    await eventually(async () => (await bot.ask("asks.list")).asks[0]?.state === "done", "the end of the request", 40_000);
    await gone();
    here(bot);
    await stateIs(bot, "live", 60_000);
    expect(await found(buyer)).toBeDefined();
    expect(await world.market.count("CreateServiceListing", "bot")).toBe(1);
  }, 150_000);

  it("comes off offer after a kill of the wallet service, and is back while the bot still waits", async () => {
    const { bot, home, buyer } = await start();
    await live(bot);
    await world.killWallet(home.paths);
    // Nobody can take it off while no wallet service runs. The next one does it first.
    expect(await found(buyer)).toBeDefined();
    await eventually(async () => await world.market.count("SetServiceListingState", "bot") >= 1, "the service to be taken off", 40_000);
    await eventually(async () => (await bot.ask("status")).ready, "the wallet service again", 40_000);
    await stateIs(bot, "live", 40_000);
    expect(await found(buyer)).toBeDefined();
  }, 120_000);

  it("comes off offer as soon as the network is back, when the bot left while it was cut", async () => {
    const { bot, buyer } = await start();
    await live(bot);
    await world.market.cut(true);
    await gone();
    await world.sleep(30_000);
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(await found(buyer)).toBeDefined();
    await world.market.cut(false);
    await offOffer(buyer, 75_000);
  }, 150_000);

  it("is off offer after a sleep of three hours, before a bot is back", async () => {
    const { bot, buyer } = await start();
    await live(bot);
    await world.sleep(3 * 3_600_000);
    await offOffer(buyer);
    // The call that was open when the computer fell asleep is no sign of a bot.
    expect(await service(bot)).toMatchObject({ state: "away", why: "nobody" });
    await gone();
    here(bot);
    await stateIs(bot, "live");
  }, 120_000);
});
