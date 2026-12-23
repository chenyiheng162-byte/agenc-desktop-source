/**
 * Two people order the same service, and all the time a better paid job is open for anybody. The bot does their orders and
 * nothing else: no order is swapped for another one, and no deposit is put down for a job nobody named.
 */
import { afterEach, describe, expect, it } from "vitest";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";

let world: World, home: BotHome, bot: RunningBot, first: Party, second: Party;
/** Pays twice what the service pays, and the limits allow it. */
let open: { id: string; task: string };
const answers: string[] = [];
afterEach(async () => { await stopBots(); await world?.close(); answers.length = 0; }, 40_000);

const TEA = { name: "Tea Lines", summary: "Two friendly lines about the tea you name.", price_usdc: "2.00", needs: ["The tea"], gives: ["Two lines of text"] };
const MINUTE = 60_000;

async function tool(name: string, args: Record<string, unknown>, session = "chat") {
  const answer = await bot.tool(name, args, session);
  answers.push(answer.ok ? answer.text : answer.message);
  return answer;
}
const found = async (who: Party) => (await who.owner.call("market.find", { query: TEA.name })).services.find(row => row.name === TEA.name);
const listing = async (who: Party) => (await eventually(() => found(who), "the service on offer", 60_000))!.listing;
const usdc = () => world.market.usdc(home.config.bot);
const steps = (step: string, who = "bot") => world.market.count(step, who);
/** Nobody took the job that is there for anybody, and nobody was sent to it. */
async function leftOpen(): Promise<void> {
  expect(await first.job(open.id)).toMatchObject({ status: "waiting" });
  expect(answers.filter(text => text.includes(open.task) || /call market_work with action next/i.test(text))).toEqual([]);
}

async function start(offer: Record<string, unknown> = {}, slow = false): Promise<void> {
  // Use the wallet's production polling cadence on a throttled connection, as in work/testing/scene.ts.
  world = await startWorld(slow ? { pollMs: 60_000, tickMs: 60_000, stepMs: 15_000 } : {});
  [first, second, home] = await Promise.all([world.party("first", { sol: 2, usdc: 50 }), world.party("second", { sol: 2, usdc: 50 }), world.enrolledHome({ sol: 1, usdc: 5 })]);
  // As in AgenC Desktop: services in USDC are paid from the main balance.
  await Promise.all([first, second].map(who => world.market.fundUsdc(who.main, 20)));
  bot = await startBot(world, home, MODULES);
  await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
  const posted = await first.post({ request: "Name one bird of the coast.", usdc: "4.00" });
  open = { id: posted.id, task: posted.task! };
  const { data } = await tool("market_sell", { action: "offer", ...TEA, ...offer });
  expect((await bot.yes(data!.ask as string)).ask).toMatchObject({ state: "done" });
}

/** The bot waits, somebody orders, the bot does it, the buyer pays. */
async function served(who: Party, wish: string, text: string, session: string, ordered: () => Promise<unknown> = async () => {}): Promise<string> {
  const before = { usdc: await usdc(), claims: await steps("ClaimTaskWithJobSpec"), sent: await steps("SubmitTaskResult") };
  let waiting = true;
  const got = (async () => {
    // After a slow claim, use its exact job for every read. A new wait could pick another order.
    let pending: string | undefined;
    for (const until = performance.now() + 120_000; performance.now() < until;) {
      const answer = await tool("market_work", pending ? { action: "read", job: pending } : { action: "wait", wait_seconds: 30 }, session);
      if (pending) expect(answer.data?.job).toBe(pending);
      if (!answer.ok || !["nothing", "looking", "taking"].includes(String(answer.data?.state))) return answer;
      if (answer.data?.state === "taking") {
        expect(answer.data.job).toMatch(/^job-[0-9a-f]{8}$/);
        pending = String(answer.data.job);
      }
    }
    throw new Error("No order came.");
  })().finally(() => { waiting = false; });
  got.catch(() => {});
  const job = await who.hire(await listing(who), wish);
  expect(waiting || (await got).ok).toBe(true);
  await ordered();
  const order = await got;
  expect(order).toMatchObject({ ok: true, data: { state: "yours", task: job.task, title: "Tea Lines", text: wish } });
  expect(await steps("ClaimTaskWithJobSpec")).toBe(before.claims + 1);
  // The deposit of this order and no other one.
  expect(before.usdc - await usdc()).toBe(300_000n);
  expect(await tool("market_work", { action: "deliver", job: order.data!.job, text }, session)).toMatchObject({ ok: true, data: { state: "sent", job: order.data!.job } });
  expect(await steps("SubmitTaskResult")).toBe(before.sent + 1);
  await eventually(async () => (await who.job(job.id)).status === "delivered", "the delivery");
  expect((await who.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe(text);
  expect((await who.approve(job.id)).status).toBe("paid");
  await eventually(async () => await usdc() === before.usdc + 1_900_000n, "the pay");
  return job.task!;
}
/** What the bot was told about its pay, by whichever answer. Every notice comes until an answer took it along. */
const paid = () => bot.ctx.events.last("paid", 50) as unknown as { job: string; amount: { units: string } }[];

describe.skipIf(worldMissing)("two buyers of one service, with a better paid job open for anybody", { timeout: 300_000 }, () => {
  it.each([
    ["one after the other", "the same chat", async () => {}, async () => {}],
    ["the seller starts anew between them", "a new chat", async () => { await bot.stop(); bot = await startBot(world, home, MODULES); await eventually(() => bot.background.context(), "the bot to be back"); }, async () => {}],
    ["the wallet service is killed between them", "a new chat", async () => { await world.killWallet(home.paths); await eventually(async () => (await bot.ask("status")).ready, "the wallet service again", 60_000); }, async () => {}],
    ["the marketplace answers slowly for the second one", "the same chat", async () => {}, async () => { await world.market.pace(400, "bot"); }],
    ["the second order is not there yet for the bot's node", "the same chat", async () => {}, async () => {}],
  ] as const)("%s, in %s", async (how, chat, between, slow) => {
    await start({}, how.startsWith("the marketplace answers slowly"));
    const before = await usdc();
    const tasks = [await served(first, "Green tea, please.", "Green tea wakes the morning.\nIt asks for nothing but water.", "chat")];
    await between();
    if (how.startsWith("the second order is not there")) {
      // The order is named by a scan before this node has it. That passes, and it must not end in the job for anybody.
      const hire = second.hire.bind(second);
      second.hire = async (...input) => { const job = await hire(...input); await world.market.behind(job.task!, 6_000, "bot"); return job; };
    }
    tasks.push(await served(second, "Black tea, please.", "Black tea keeps the night awake.\nIt is patient with milk.", chat === "a new chat" ? "chat-2" : "chat", slow));
    await world.market.pace(0, "bot");

    expect(new Set(tasks).size).toBe(2);
    await eventually(() => paid().length >= 2, "both payments", 60_000);
    // Twice the price less the fee, once for each buyer, and nothing is still out.
    expect(paid().map(event => event.amount.units)).toEqual(["1900000", "1900000"]);
    expect(await usdc()).toBe(before + 3_800_000n);
    for (const [who, count] of [["first", 1], ["second", 1]] as const) expect(await steps("AcceptTaskResult", who)).toBe(count);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await steps(step)).toBe(2);
    await leftOpen();
  });
});

describe.skipIf(worldMissing)("an order that is gone between the status and the take", { timeout: 300_000 }, () => {
  it.each(["called off by its buyer", "over, its time ran out"])("is not swapped for the order beside it or for the job for anybody (%s)", async how => {
    // A service left on offer during sleep can have only one open order. Use the ordinary
    // service and mark a waiter for each purchase, without taking either order yet.
    await start({ delivery_hours: 1 });
    async function ordered(who: Party, wish: string) {
      const stopWaiting = bot.ctx.presence.here();
      try { return await who.hire(await listing(who), wish); }
      finally { stopWaiting(); }
    }
    const before = await usdc();
    const gone = await ordered(first, "Green tea, please.");
    // An order nobody takes ends after an hour. The second one came forty minutes later.
    await world.sleep(40 * MINUTE);
    const beside = await ordered(second, "Black tea, please.");
    const status = () => tool("market_status", { routine: true }, "run");
    const seen = await eventually(async () => { const now = await status(); return now.ok && now.data?.order_waits && now; }, "the order in the status", 60_000);
    // Who ordered first is served first.
    expect(seen.data!.order_waits).toBe(gone.task);

    if (how.startsWith("called off")) expect((await first.owner.call("jobs.refund", { jobId: gone.id })).job.status).toBe("refunded");
    else await world.sleep(25 * MINUTE);
    expect(await tool("market_work", { action: "take", task: gone.task }, "run")).toMatchObject({ ok: false, error: "gone" });
    // Named once more, as an answer may say: still nothing else.
    expect(await tool("market_work", { action: "take", task: gone.task }, "run")).toMatchObject({ ok: false, error: "gone" });
    expect(await steps("ClaimTaskWithJobSpec")).toBe(0);
    expect(await usdc()).toBe(before);

    // The next look names the order that is still there, and the take is for exactly that one.
    const next = await eventually(async () => { const now = await status(); return now.ok && now.data?.order_waits === beside.task && now; }, "the other order in the status", 90_000);
    expect(next.ok && next.text).toContain(`call market_work with action take and task ${beside.task}.`);
    expect(await tool("market_work", { action: "take", task: beside.task }, "run")).toMatchObject({ ok: true, data: { state: "yours", task: beside.task, text: "Black tea, please." } });
    expect(await steps("ClaimTaskWithJobSpec")).toBe(1);
    expect(before - await usdc()).toBe(300_000n);
    await eventually(async () => (await first.job(gone.id)).status === "refunded", "the price back at its buyer", 120_000);
    await leftOpen();
  });
});
