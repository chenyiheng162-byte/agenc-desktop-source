/** The owner's limits end by time, count, risk or orders. Nothing new starts, and what is in hand is finished. */
import { afterEach, describe, expect, it } from "vitest";
import { hand, take, waiting, worker } from "../buy/testing.js";
import type { LimitsInput, Notice } from "../contract.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";

let world: World, other: Party, home: BotHome, bot: RunningBot, heard: Notice[];
afterEach(async () => { await stopBots(); await world?.close(); }, 40_000);

const start = async () => { bot = await startBot(world, home, MODULES, { log: !!process.env.BOT_LOG }); };
async function setUp(limits: (now: number) => LimitsInput) {
  heard = [];
  world = await startWorld({ keepLogs: !!process.env.BOT_LOG });
  [other, home] = await Promise.all([world.party("other", { sol: 3, usdc: 50 }), world.enrolledHome({ sol: 1, usdc: 5 })]);
  await start();
  await bot.mayWork(limits(world.now()));
}
const working = (change: Partial<NonNullable<LimitsInput["work"]>> = {}, ms = 86_400_000) => (now: number): LimitsInput =>
  sampleLimits(now, { until: now + ms, buy: null, work: { kinds: ["text"], jobs: 5, perJobCents: 100, totalCents: 500, minPayCents: 50, ...change } });

/** One call as a connector makes it: any answer can bring a notice, and what was written to the chat counts as said. */
async function tool(name: string, args?: Record<string, unknown>) {
  const answer = await bot.tool(name, args), notices = answer.notices ?? [];
  heard.push(...notices);
  await bot.ask("notice.shown", { ids: notices.map(notice => notice.id) });
  return answer;
}
const work = (action: string, more: object = {}) => tool("market_work", { action, ...more });
async function status(): Promise<{ text: string; ended: number }> {
  const answer = await tool("market_status");
  return { text: answer.ok ? answer.text : answer.message, ended: heard.filter(notice => notice.kind === "limits_ended").length };
}
async function next(): Promise<string> {
  const got = await eventually(async () => { const answer = await work("next", { wait_seconds: 5 }); return answer.data?.state === "yours" && answer; }, "a job in hand", 40_000);
  return got.data.job as string;
}
/** Asks for the order until it is where it should be. Whatever is told on the way is heard. */
const until = (order: string, state: string) =>
  eventually(async () => (await tool("market_buy", { action: "read", order })).data?.state === state, `the order to be ${state}`, 30_000);
const post = (words: string) => other.post({ request: `Write one line about ${words}.`, usdc: "1.00", days: 3 });
async function finish(job: string, posted: string) {
  expect(await work("deliver", { job, text: "One line." })).toMatchObject({ ok: true, data: { state: "sent" } });
  expect((await other.approve(posted)).status).toBe("paid");
  await eventually(async () => { await status(); return heard.some(notice => notice.kind === "paid"); }, "the notice of the pay");
}

describe.skipIf(worldMissing)("limits that end", { timeout: 120_000 }, () => {
  it("by time, while the computer sleeps with a job in hand: that one is finished and paid, no other is taken, and it is said once", async () => {
    await setUp(working({}, 2 * 3_600_000));
    const first = await post("salt");
    const job = await next();
    await world.sleep(3 * 3_600_000);
    await eventually(async () => (await status()).ended === 1, "the notice of the end");
    expect((await status()).text).toContain("The limits ended (the time is over). Nothing new is started.");
    // The job in hand comes first, whatever the limits say.
    expect(await work("next")).toMatchObject({ ok: true, data: { job } });
    await finish(job, first.id);

    const second = await post("pepper");
    expect(await work("next")).toMatchObject({ ok: false, error: "off", message: expect.stringContaining("The limits are used up or over") });
    // Named by the person it is asked for, and taken only after a yes.
    const asked = await eventually(async () => { const answer = await work("take", { task: second.task }); return answer.ok && answer; }, "the request to take it");
    expect(asked).toMatchObject({ data: { state: "asked" } });
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
    // Nothing of it is said again after a new start.
    await bot.stop();
    await start();
    expect((await status()).ended).toBe(1);
    expect(bot.ctx.events.last("limits", 100).filter(event => event.state === "ended")).toHaveLength(1);
    await bot.yes(asked.data.ask);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(2);
  });

  it("by count: the last job it allows is taken, and none after it", async () => {
    await setUp(working({ jobs: 1 }));
    const first = await post("salt");
    const job = await next();
    await finish(job, first.id);
    await post("pepper");
    expect(await work("next", { wait_seconds: 5 })).toMatchObject({ ok: false, error: "off" });
    await eventually(async () => (await status()).ended === 1, "the notice of the end");
    // It came together with that very job, so it does not sound as if the job were over.
    expect(heard.find(notice => notice.kind === "limits_ended")!.text).toBe("Your limits allow nothing new after this job. It still goes on to its end. For more set new limits.");
    expect((await status()).text).toContain("The limits ended (used up).");
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  });

  it("by risk: a deposit that is out leaves no room for another one, and is free again after the delivery", async () => {
    // One job of 1.00 USDC holds a deposit of 0.30 USDC.
    await setUp(working({ perJobCents: 30, totalCents: 30 }));
    const first = await post("salt");
    const job = await next();
    expect((await bot.ctx.limits()).left).toMatchObject({ riskCents: 0, jobs: 4 });
    expect((await status()).text).toContain("Deposits out for jobs in hand: 0.30 USDC.");
    await finish(job, first.id);
    expect((await status()).text).not.toContain("Deposits out");
    expect((await status()).text).toMatch(/^Payment received: 0\.95 USDC for "Write one line about salt", \w+ \d+, \d\d:\d\d UTC\.$/m);
    const second = await post("pepper");
    const again = await next();
    expect(again).not.toBe(job);
    expect((await bot.ctx.limits()).state).toBe("on");
    await finish(again, second.id);
    expect((await status()).ended).toBe(0);
  });

  it("by orders: the first one goes out alone, the second waits for the owner, and the first is still paid after its end", async () => {
    await setUp(now => sampleLimits(now, { work: null, buy: { orders: 1, perOrderCents: 200, totalCents: 200, payAlone: true } }));
    await worker(other);
    const haiku = { action: "post", title: "Haiku about a pier", request: "Write a haiku about a pier.", deliver: "Three lines as text.", reward_usdc: "1.00",
      deliver_hours: 24, review_hours: 24, checks: ["Three lines"], reason: "You asked for a poem." };
    const placed = await tool("market_buy", haiku);
    expect(placed).toMatchObject({ ok: true, data: { state: "placed" } });
    expect(await tool("market_buy", { ...haiku, title: "Haiku about a gull", request: "Write a haiku about a gull." })).toMatchObject({ ok: true, data: { state: "asked" } });
    const { task } = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: home.config.agentId })).jobs.find(job => job.status === "waiting" && job.task), "the posted job");
    await take(other, task!);
    await until(placed.data.order, "taken");
    await hand(other, task!, "Wood over water.\nA lamp counts the slow boats home.\nRope sleeps in a ring.");
    // It pays alone only for what a bot has read.
    await until(placed.data.order, "delivered");
    const pay = await tool("market_buy", { action: "pay", order: placed.data.order });
    if (pay.data?.state === "asked") await bot.yes(await waiting(bot, "pay"));
    await until(placed.data.order, "paid");
    await eventually(async () => (await status()).ended === 1, "the notice of the end");
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect(await world.market.count("CreateTaskHumanless", "bot")).toBe(1);
  });
});
