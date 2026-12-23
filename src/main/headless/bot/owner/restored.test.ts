/**
 * A wallet that came from a backup with a job in hand and an order under way. The wallet service takes no work with it
 * until the owner says that the old computer is off. The keys and files of a restore are in setup.test.ts.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetDesks } from "../buy/module.js";
import type { BotContext } from "../contract.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, guard, sampleLimits, startWorld, TEST_PASSPHRASE, worldMissing, type BotHome, type World } from "../testing/world.js";
import { lettingIn } from "../work/hand.js";
import { Home } from "./home.js";
import { Ui, type Status } from "./pages.js";
import { restoreWaits } from "./restored.js";
import { start } from "./start.js";
import { Talk } from "./talk.js";
import { channelOf } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import { keepHome, markRestored } from "./testing/restored.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

let world: World | undefined;
let ui: Ui | undefined;
afterEach(async () => {
  ui?.close();
  await stopBots();
  await world?.close();
  world = ui = undefined;
});

const held = (ctx: BotContext) => eventually(async () => (await ctx.wallet.call("work.list", { agentId: ctx.agentId, scopedWork: true })).held, "the claimed job");
async function claim(ctx: BotContext, task: string): Promise<void> {
  const { wallet, agentId } = ctx;
  await eventually(async () => (await wallet.call("work.list", { agentId, task, scopedWork: true })).jobs.some((job) => job.task === task), "the job on the list");
  const quote = await wallet.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  await guard(wallet, "work.apply", { id: quote.id });
  await held(ctx);
}
const TEXT = "Green, grey and a blue without a name.";
/** The owner's screen over a bot that runs. `fresh`: right after the setup. */
function open(bot: RunningBot, home: BotHome, fresh = false) {
  const seat = new Seat(70, 24);
  ui = new Ui(seat.port, (): Status => app.status, world!.now);
  const app: App = { ui, now: world!.now, log: vi.fn(), talk: new Talk(async () => channelOf(bot.ask), 30_000), config: home.config, home: new Home(home.paths), replace: null as never,
    status: { wallet: "saved", risk: null, canStop: false } };
  return { seat, app, pages: start(app, fresh) };
}

describe.skipIf(worldMissing !== null)("a wallet that came from a backup", () => {
  it("takes no work until the owner says that the old computer is gone, and then goes on with what it had in hand", async () => {
    world = await startWorld();
    const { market } = world;
    const buyer = await world.party("buyer", { sol: 2, usdc: 50 });
    const home = await world.enrolledHome({ sol: 1, usdc: 5, mainSol: 1, mainUsdc: 10 });
    const first: RunningBot = await startBot(world, home, MODULES);
    await first.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Name three colours of the sea.", usdc: "1.00" });
    await claim(first.ctx, job.task!);
    expect(await first.tool("market_buy", { action: "post", title: "Ten names for a bakery", request: "Write ten names for a small bakery in Vienna.", deliver: "A list of ten names as text.", reward_usdc: "1.00" }))
      .toMatchObject({ ok: true });
    await eventually(async () => (await first.ask("status")).orders.length === 1, "the order");
    await first.stop();
    markRestored(home, world.now());
    const landed = (await market.landed()).length;

    const bot = await startBot(world, home, MODULES);
    expect(await bot.ask("limits.get")).toMatchObject({ state: "off", limits: null });
    const { seat, app, pages } = open(bot, home, true);
    await seat.see("The old computer must be gone. Two computers with the same wallet work against each other.", 60_000);
    expect(seat.prose).toContain("Let your bot work on this computer again");
    expect(seat.prose).toMatch(/The backup is from [A-Z][a-z]{2} \d+, \d\d:\d\d UTC\. AgenC still looks for orders from after it\./);
    expect(seat.prose).toContain("Left from the old computer:");
    expect(seat.prose).toMatch(/Your bot's job: .*colours of the sea/);
    expect(seat.prose).toMatch(/Your bot's order: .*bakery/);
    expect(seat.glass.picked()).toBe("> B  Not yet, or I do not know");
    await seat.choose("b");
    await seat.see("Your bot takes no job here until you say that the old computer is gone.", 60_000);
    await seat.choose("g");
    await seat.see("It is gone, my passphrase comes next", 60_000);
    await seat.choose("y");
    await seat.see("Type your passphrase to let your bot work here.");
    await seat.enter("not the passphrase");
    await seat.see("That is not your passphrase.", 60_000);
    expect(restoreWaits(app.home)).toBe(true);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Your bot may work here now", 90_000);
    await seat.choose(" ");
    await seat.see("Your bot in AgenC Market", 60_000);
    expect(restoreWaits(app.home)).toBe(false);
    expect(seat.prose).not.toContain("came from a backup");
    seat.hangUp();
    await pages.catch(() => undefined);
    // Saying so sent nothing.
    expect((await market.landed()).length).toBe(landed);

    // The bot gets the job it had in hand, as it does in the chat, and hands it in: one claim, one delivery.
    const next = await bot.tool("market_work", { action: "next", wait_seconds: 0 });
    expect(next).toMatchObject({ ok: true, data: { state: "yours", text: "Name three colours of the sea." } });
    expect(await bot.tool("market_work", { action: "deliver", job: next.data.job, text: TEXT })).toMatchObject({ ok: true, data: { state: expect.not.stringMatching("asked") } });
    await buyer.approve(job.id);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await market.count(step, "bot")).toBe(1);
  });

  it("hands in the job it had in hand after the registration got its own yes, when the first yes did not cover that", async () => {
    world = await startWorld();
    const { market } = world;
    const buyer = await world.party("buyer", { sol: 2, usdc: 50 });
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const first = await startBot(world, home, MODULES);
    await first.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Name three colours of the sea.", usdc: "1.00" });
    await claim(first.ctx, job.task!);
    await first.stop();
    const restoredAt = world.now();
    markRestored(home, restoredAt);
    const bot = await startBot(world, home, MODULES);
    await lettingIn(bot.ctx, () => bot.ask("owner.run", { secret: home.secret, method: "business.resume" as never, params: { restoredAt } }));

    const next = await bot.tool("market_work", { action: "next", wait_seconds: 0 });
    expect(next).toMatchObject({ ok: true, data: { state: "yours" } });
    const kept = await bot.tool("market_work", { action: "deliver", job: next.data.job, text: TEXT });
    expect(kept).toMatchObject({ ok: true, text: expect.stringContaining("is checked and kept, and goes to the buyer by itself after a yes."), data: { state: "asked", ask: expect.any(String) } });
    expect(await market.count("SubmitTaskResult", "bot")).toBe(0);
    expect(await bot.yes(kept.data.ask as string)).toMatchObject({ ask: { kind: "register", state: "done" } });
    await eventually(async () => await market.count("SubmitTaskResult", "bot") === 1, "the hand-in by itself", 60_000);
    await buyer.approve(job.id);
    expect(await market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  });

  it.each([["after your backup", true], ["before this computer was replaced", false]] as const)("says that an order from %s is looked for, and that it was found", async (from, backup) => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const old = await startBot(world, home, MODULES);
    await old.mayWork(sampleLimits(world.now()));
    // What a wallet signs in its first two minutes it cannot miss later.
    await world.sleep(3 * 60_000);
    await old.stop();
    const back = keepHome(home, join(world.dir, "copy"));
    forgetDesks();
    const first = await startBot(world, home, MODULES);
    expect(await first.tool("market_buy", { action: "post", title: "Ten names for a bakery", request: "Write ten names for a small bakery in Vienna.", deliver: "A list of ten names as text.", reward_usdc: "1.00" }))
      .toMatchObject({ ok: true });
    await eventually(async () => (await first.ask("status")).orders.length === 1, "the order");
    await first.stop();
    forgetDesks();
    back();
    // Without a backup the wallet service notices by itself that its records are older than the chain.
    if (backup) markRestored(home, world.now());
    const landed = (await world.market.landed()).length;

    const bot = await startBot(world, home, MODULES);
    const { seat, app, pages } = open(bot, home);
    await seat.see(`AgenC still looks for orders from ${from}.`, 60_000);
    await seat.see("1 order is under way.", 60_000);
    if (!backup) expect(seat.prose).toContain("The records on this computer were older than the marketplace, so the limits were switched off.");
    expect((await bot.ask("limits.get")).state).toBe("off");
    // What the old computer sent last can still land. After that the look is whole.
    await world.sleep(4 * 60_000);
    await seat.see(`1 order from ${from} was found.`, 90_000);
    expect(seat.prose).toContain("1 order is under way.");
    expect(restoreWaits(app.home)).toBe(backup);
    seat.hangUp();
    await pages.catch(() => undefined);
    expect((await world.market.landed()).length).toBe(landed);
  });
});

describe.skipIf(worldMissing !== null)("a wallet that cannot be opened", () => {
  it("says so before anything else, with what helps", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1 });
    rmSync(home.paths.machineKey);
    const bot = await startBot(world, home, MODULES);
    const { seat, pages } = open(bot, home);
    await seat.see("Your bot in AgenC Market The key file of the bot's wallet is missing. Restore the backup.", 60_000);
    expect(seat.prose).not.toMatch(/limits(:| are)? off/i);
    seat.hangUp();
    await pages.catch(() => undefined);
  });
});
