/**
 * Stopping for good on a local chain with the genuine wallet service: refused while something is under way, then the deposit for
 * taking jobs comes back, and the bot's money too when the owner wants it. What moved is counted on the chain.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotContext } from "../contract.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, guard, sampleLimits, startWorld, TEST_PASSPHRASE, worldMissing, type BotHome, type World } from "../testing/world.js";
import { Home } from "./home.js";
import { more } from "./more.js";
import { Ui, type Status } from "./pages.js";
import { stopForGood } from "./retire.js";
import { Talk } from "./talk.js";
import { channelOf } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

let world: World | undefined;
let ui: Ui | undefined;
afterEach(async () => {
  ui?.close();
  await stopBots();
  await world?.close();
  world = ui = undefined;
});

function sit(at: World, home: BotHome, bot: RunningBot, columns = 84, rows = 24): { seat: Seat; app: App } {
  const seat = new Seat(columns, rows);
  ui = new Ui(seat.port, (): Status => app.status, at.now);
  const app: App = { ui, now: at.now, log: vi.fn(), talk: new Talk(async () => channelOf(bot.ask), 30_000), config: home.config, home: new Home(home.paths), replace: null as never,
    status: { wallet: "saved", risk: null, canStop: true } };
  return { seat, app };
}
/** Take a job and hand it in, as the bot's own tools do. */
async function claim({ wallet, agentId }: BotContext, task: string): Promise<string> {
  await eventually(async () => (await wallet.call("work.list", { agentId, task, scopedWork: true })).jobs.some((job) => job.task === task), "the job on the list");
  const quote = await wallet.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  await guard(wallet, "work.apply", { id: quote.id });
  const held = await eventually(async () => (await wallet.call("work.list", { agentId, scopedWork: true })).held, "the claimed job");
  return held.claimId!;
}
async function handIn({ wallet, agentId }: BotContext, task: string, claimId: string): Promise<void> {
  const { hash } = await wallet.call("work.write", { agentId, task, text: "Green, grey and a blue without a name.", claimId });
  const submit = await wallet.call("work.quote", { agentId, task, action: "submit", expectedResultHash: hash, scopedWork: true });
  await guard(wallet, "work.apply", { id: submit.id });
}

describe.skipIf(worldMissing !== null)("stopping for good", () => {
  it("waits until nothing is under way, then the deposit comes back, and all of the bot's money when the owner wants it", async () => {
    world = await startWorld();
    const { market } = world;
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), world.enrolledHome({ sol: 0.5, usdc: 5, mainSol: 1, mainUsdc: 10 })]);
    const bot = await startBot(world, home, MODULES);
    await bot.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Name three colours of the sea.", usdc: "1.00" });
    const claimId = await claim(bot.ctx, job.task!);
    await eventually(async () => (await bot.ask("status")).jobs.length === 1, "the job in the status");

    const { seat, app } = sit(world, home, bot);
    const refused = more(app);
    await seat.see("These are needed rarely");
    await seat.choose("4");
    await seat.see("Not now: 1 job is still open. Come back when it is finished.", 60_000);
    await seat.choose(" ");
    await seat.see("These are needed rarely");
    await seat.choose("b");
    await refused;
    expect(await market.count("DeregisterAgent", "bot")).toBe(0);

    await handIn(bot.ctx, job.task!, claimId);
    await buyer.approve(job.id);
    await eventually(async () => (await bot.ask("status")).jobs.length === 0, "no job in the status", 60_000);
    const before = { owner: await market.usdc(home.config.owner), bot: await market.usdc(home.config.bot), sol: await market.balance(home.config.bot) };

    const done = stopForGood(app);
    await seat.see(/Comes back +0\.\d+ SOL, the deposit for taking jobs, to the bot's wallet/, 60_000);
    expect(seat.prose).toContain("Is lost its place on the marketplace, its services there and its ratings");
    expect(seat.prose).toContain("This cannot be undone");
    expect(seat.glass.picked()).toBe("> B  Back, change nothing");
    await seat.choose("y");
    await seat.see("Type your passphrase to stop for good.");
    await seat.enter("not the passphrase");
    await seat.see("That is not your passphrase.", 60_000);
    expect((await bot.ask("limits.get")).state).toBe("on");
    const earn = async () => (await bot.ctx.reader.call("overview", { fresh: true })).agents.find(({ id }) => id === home.config.agentId)!.earn;
    // Who goes back here has changed nothing: the bot still takes jobs.
    expect((await earn()).enabled).toBe(true);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see("Your bot stopped working for good.", 120_000);
    expect(seat.prose).toMatch(/The deposit of 0\.\d+ SOL is in its wallet again\. All limits are off\./);
    expect((await bot.ask("limits.get")).state).toBe("off");
    // The network took a little of it.
    expect(await market.balance(home.config.bot)).toBeGreaterThan(before.sol + 5_000_000n);
    expect((await earn()).retired).toBe(true);
    // Nobody is asked to register this wallet again. That could never go through.
    expect(await bot.tool("market_work", { action: "next" })).toMatchObject({ ok: false, error: "off", again: "never", message: expect.stringContaining("stopped for good") });
    expect(await bot.tool("market_sell", { action: "offer", name: "Haiku writer", summary: "A haiku about your topic.", price_usdc: "1.00", needs: ["A topic"], gives: ["A haiku"] }))
      .toMatchObject({ ok: false, error: "off", again: "never" });
    expect((await bot.tool("market_status") as { text: string }).text).not.toContain("registered");
    expect((await bot.ask("asks.list")).asks.filter(({ state }) => state === "open")).toEqual([]);

    // The question at the end: the bot's money back to its owner, in both currencies, with one passphrase.
    await seat.choose("y");
    await seat.see("Bring the bot's money back 1. ");
    expect(seat.prose).toMatch(/1\. 5\.\d+ USDC from the bot's wallet to your wallet 2\. 0\.\d+ SOL from the bot's wallet to your wallet/);
    await seat.enter(TEST_PASSPHRASE);
    await seat.see(/Done .*USDC went to your wallet\..* SOL went to your wallet\./, 120_000);
    await seat.choose(" ");
    await done;
    expect(await market.usdc(home.config.bot)).toBe(0n);
    expect(await market.usdc(home.config.owner)).toBe(before.owner + before.bot);
    expect(await market.balance(home.config.bot)).toBe(0n);

    // A second time there is nothing left to stop and nothing left to bring back.
    const again = stopForGood(app);
    await seat.see("The bot's wallet is empty Your bot stopped working for good already.", 60_000);
    await seat.choose(" ");
    await again;
  });

  it("says that nothing is locked when the bot never took a job, and leaves its money alone on a no", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 0.2, usdc: 3, mainSol: 1 });
    const bot = await startBot(world, home, MODULES);
    const before = (await world.market.landed()).length;
    const { seat, app } = sit(world, home, bot, 60, 18);
    const done = stopForGood(app);
    await seat.see("Your bot never took a job here, so no deposit is locked.", 60_000);
    expect(seat.prose).toContain("The bot's wallet holds 3.00 USDC and 0.2 SOL.");
    expect(seat.glass.picked()).toBe("> N  No, leave it there");
    await seat.choose("\r");
    await done;
    expect((await world.market.landed()).length).toBe(before);
  });

  it.each(["lost the answer", "was killed"])("knows after the wallet service %s under the yes whether the bot was taken off, and never does it twice", async (fault) => {
    world = await startWorld();
    const { market } = world;
    const home = await world.enrolledHome({ sol: 0.5, usdc: 1, mainSol: 1 });
    const bot = await startBot(world, home, MODULES);
    await bot.mayWork(sampleLimits(world.now()));
    const { seat, app } = sit(world, home, bot);
    let done = stopForGood(app);
    await seat.see("Yes, stop for good", 60_000);
    await seat.choose("y");
    await seat.see("Type your passphrase to stop for good.");
    await seat.type(TEST_PASSPHRASE);
    if (fault === "was killed") await market.busy(4_000);
    else await market.loseAnswers(1);
    seat.send("\r");
    if (fault === "was killed") {
      // Its answers take long, so it is in the middle of it.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await world.killWallet(home.paths);
    }
    const END = /Bring the bot's money back\?|Your bot was not stopped|The answer is not here yet/;
    await seat.see(END, 120_000);
    // "Not stopped" only when that is known: the marketplace took it, and its answer was lost.
    if (fault === "lost the answer") expect(seat.prose).not.toContain("was not stopped");
    // Whatever the page said: another look settles it.
    for (let look = 0; look < 6 && !seat.prose.includes("Bring the bot's money back?"); look += 1) {
      await seat.choose(" ");
      await done.catch(() => undefined);
      await eventually(async () => (await bot.ask("status")).ready, "the wallet service", 60_000);
      done = stopForGood(app);
      await seat.see(/Yes, stop for good|Bring the bot's money back\?/, 60_000);
      if (seat.prose.includes("Bring the bot's money back?")) break;
      await seat.choose("y");
      await seat.see("Type your passphrase to stop for good.");
      await seat.enter(TEST_PASSPHRASE);
      await seat.see(END, 120_000);
    }
    // It can be answered once the question is there, not while the page still reads what the wallet holds.
    await seat.see("No, leave it there", 60_000);
    await seat.choose("n");
    await done;
    await eventually(async () => (await bot.ask("status")).ready, "the wallet service", 60_000);
    expect((await bot.ctx.reader.call("overview", { fresh: true })).agents.find(({ id }) => id === home.config.agentId)!.earn.retired).toBe(true);
    expect(await market.count("DeregisterAgent", "bot")).toBe(1);
  });
});
