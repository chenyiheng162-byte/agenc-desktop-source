/**
 * The owner says no to paying a delivery. Without another decision the marketplace pays it by itself, so the no leads to the
 * other ways out, down to their passphrase. On a local chain with the genuine wallet service: where the money is at the end.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetDesks } from "../buy/module.js";
import { hand, take, worker } from "../buy/testing.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, TEST_PASSPHRASE, worldMissing, type BotHome, type World } from "../testing/world.js";
import { decisions, undecided } from "./asks.js";
import { Home } from "./home.js";
import { Ui, type Status } from "./pages.js";
import { start } from "./start.js";
import { Talk } from "./talk.js";
import { channelOf } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });
const HOUR = 3_600_000;
const WHY = "It is one word and no haiku of three lines.";

let world: World | undefined;
let ui: Ui | undefined;
afterEach(async () => {
  ui?.close();
  await stopBots();
  await world?.close();
  world = ui = undefined;
});

async function sit(home: BotHome, bot: RunningBot): Promise<{ seat: Seat; app: App }> {
  ui?.close();
  const seat = new Seat(70, 24);
  ui = new Ui(seat.port, (): Status => app.status, world!.now);
  const app: App = { ui, now: world!.now, log: vi.fn(), talk: new Talk(async () => channelOf(bot.ask), 30_000), config: home.config, home: new Home(home.paths), replace: null as never,
    status: { wallet: "saved", risk: null, canStop: true } };
  return { seat, app };
}
/** A job for 2.00 USDC that somebody delivered badly, and the request to pay for it. */
async function badDelivery(): Promise<{ home: BotHome; bot: RunningBot; other: Awaited<ReturnType<typeof worker>>; task: string; money: () => Promise<bigint> }> {
  world = await startWorld();
  const [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 20 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
  const bot = await startBot(world, home, MODULES);
  const posted = await bot.tool("market_buy", { action: "post", title: "Haiku about a lighthouse", request: "Write a haiku about a lighthouse at night. Three lines, in English.", deliver: "Three lines as text.", reward_usdc: "2.00", deliver_hours: 24 });
  await bot.yes(posted.data.ask as string);
  const task = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId })).jobs.find((job) => job.status === "waiting")?.task, "the task");
  await take(other, task);
  await hand(other, task, "No.");
  await eventually(async () => (await bot.tool("market_buy", { action: "read", order: posted.data.order })).data?.state === "delivered", "the delivery", 40_000);
  await eventually(async () => (await bot.ask("asks.list")).asks.some((ask) => ask.kind === "pay" && ask.state === "open"), "the request to pay", 20_000);
  return { home, bot, other, task, money: () => world!.market.usdc(home.config.bot) };
}
/** Goes on to the last part of a page. */
async function readOn(seat: Seat): Promise<void> {
  const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
  for (let part = 2; part <= parts; part += 1) {
    await seat.choose(" ");
    await seat.see(`(${part}/${parts})`);
  }
}
async function no(seat: Seat): Promise<void> {
  await seat.see('Pay for "Haiku about a lighthouse"', 60_000);
  await seat.see("Mark yes", 60_000);
  expect(seat.prose).toMatch(/Yes pays 2\.00 USDC to the worker /);
  await seat.choose("n");
  await seat.see("You said no", 60_000);
  // What happens now, also by itself, with the time.
  expect(seat.prose).toMatch(/2\.00 USDC is paid by itself on [A-Z][a-z]{2} \d+, \d\d:\d\d UTC/);
}

describe.skipIf(worldMissing !== null)("a no to a payment", () => {
  it("turned into a turn-down with one line and the passphrase: the money comes back", async () => {
    const { home, bot, money } = await badDelivery();
    const { seat, app } = await sit(home, bot);
    const done = decisions(app);
    await no(seat);
    expect(seat.glass.picked()).toBe("> 3  Decide later");
    expect(seat.prose).toContain("1 Turn it down and get the money back 2 Ask for changes");
    await seat.choose("1");
    await seat.see("Why? The worker and everybody else can read it.");
    await seat.enter("  ");
    // The part that asked wants more than that.
    await seat.see("Write one line for the seller", 60_000);
    await seat.enter(WHY);
    await seat.see('Turn down "Haiku about a lighthouse"', 60_000);
    await seat.see("Yes, your passphrase comes next", 60_000);
    expect(seat.prose).toContain(WHY);
    expect(seat.prose).toContain("Yes turns it down. Nothing is paid now.");
    expect(seat.prose).toMatch(/2\.00 USDC is paid by itself on [A-Z][a-z]{2} \d+, \d\d:\d\d UTC/);
    await readOn(seat);
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Then close this window.", 120_000);
    expect(seat.prose).toContain("Done");
    await seat.choose(" ");
    await done;
    const before = await money();
    await world!.sleep(73 * HOUR);
    await eventually(async () => await money() === before + 2_000_000n, "the money to come back", 60_000);
    expect(await world!.market.count("AcceptTaskResult")).toBe(0);
  });

  it("turned into a wish for changes with one line and the passphrase", async () => {
    const { home, bot } = await badDelivery();
    const { seat, app } = await sit(home, bot);
    const done = decisions(app);
    await no(seat);
    await seat.choose("2");
    await seat.see("What is missing? The worker and everybody else can read it.");
    await seat.enter("Please send three lines, as the job says.");
    await seat.see('Ask for changes to "Haiku about a lighthouse"', 60_000);
    await seat.see("Yes, your passphrase comes next", 60_000);
    expect(seat.prose).toContain("Yes sends it back. Nothing is paid now.");
    await readOn(seat);
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Then close this window.", 120_000);
    expect(seat.prose).toContain("Done");
    await seat.choose(" ");
    await done;
    expect(await world!.market.count("RequestChanges", "bot")).toBe(1);
    // It is decided, so nothing is left to choose.
    expect(undecided((await bot.ask("asks.list")).asks, world!.now())).toEqual([]);
  });

  it("left for later stays on the first page with the time it is paid by itself, also after a restart, until then", async () => {
    const { home, bot: first } = await badDelivery();
    const { seat, app } = await sit(home, first);
    const done = decisions(app);
    await no(seat);
    await seat.choose("3");
    await done;
    await first.stop();
    forgetDesks();

    const bot = await startBot(world!, home, MODULES);
    const again = await sit(home, bot);
    const pages = start(again.app).catch((error: unknown) => error);
    await again.seat.see("1 thing waits for you.", 60_000);
    expect(again.seat.prose).toMatch(/Pay .*"Haiku about a lighthouse": paid by itself on [A-Z][a-z]{2} \d+, \d\d:\d\d UTC/);
    await again.seat.choose("1");
    await again.seat.see("You said no", 60_000);
    expect(again.seat.prose).toContain("1 Turn it down and get the money back");
    await again.seat.choose("3");
    await again.seat.see("1 thing waits for you.", 60_000);
    // Its time is over: there is nothing to decide any more. The page ended long ago, because nobody sat there.
    await world!.sleep(25 * HOUR);
    expect(await pages).toMatchObject({ reason: "idle" });
    const last = await sit(home, bot);
    const later = start(last.app);
    await last.seat.see("Nothing waits for you.", 60_000);
    last.seat.hangUp();
    await later.catch(() => undefined);
  });
});
