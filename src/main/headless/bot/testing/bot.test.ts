import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { guard } from "../background/run.js";
import type { BotContext, BotModule } from "../contract.js";
import { MODULES } from "../registry.js";
import { killProcesses, openChat, runBot, sayOf, startBot, stopBots } from "./bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type World } from "./world.js";

let world: World;
afterEach(async () => { await stopBots(); killProcesses(); await world?.close(); }, 30_000);

/** The shortest way through a job, for tests of the parts around it. */
async function work(ctx: BotContext, task: string, text: string): Promise<void> {
  const { agentId, wallet } = ctx;
  await eventually(async () => (await wallet.call("work.list", { agentId, task, scopedWork: true })).jobs.length > 0, "the job on the list");
  const claim = await wallet.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  await guard(wallet, "work.apply", { id: claim.id });
  const held = await eventually(async () => (await wallet.call("work.list", { agentId, scopedWork: true })).held, "the claim");
  const { hash } = await wallet.call("work.write", { agentId, task, text, claimId: held.claimId });
  const submit = await wallet.call("work.quote", { agentId, task, action: "submit", expectedResultHash: hash, scopedWork: true });
  await guard(wallet, "work.apply", { id: submit.id });
}
const quiet: BotModule = { name: "quiet", tools: MODULES.find(module => module.name === "status")!.tools, pace: () => "quick" };

describe.skipIf(worldMissing)("a bot with the genuine wallet service", () => {
  it("tells a payment once, only when it is final, also after a restart", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 20 }), world.enrolledHome({ sol: 0.4, usdc: 5 })]);
    let bot = await startBot(world, home, [quiet]);
    await bot.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Write one friendly sentence about a harbour.", usdc: "1.00" });
    await work(bot.ctx, job.task!, "The harbour smiles at every boat that comes home.");
    await world.market.finalize(false);
    await buyer.approve(job.id);
    await eventually(async () => (await bot.ctx.reader.call("activity.list", {})).activity.some(row => row.kind === "earned"), "the pay");
    await bot.background.tick();
    expect((await bot.tool("market_status")).notices).toBeUndefined();
    await world.market.finalize(true);
    const told = await eventually(async () => { await bot.background.tick(); return (await bot.tool("market_status")).notices; }, "the notice");
    expect(told).toMatchObject([{ kind: "paid", text: expect.stringMatching(/^Payment received: 0\.95 USDC for "Write one friendly sentence/) }]);
    await bot.ask("notice.shown", { ids: told.map(notice => notice.id) });
    const [event] = bot.ctx.events.last("paid");
    expect(event).toMatchObject({ task: job.task, from: "open", amount: { asset: "USDC", units: "950000" }, signature: expect.any(String), slot: expect.any(Number) });
    await bot.stop();
    bot = await startBot(world, home, [quiet]);
    await bot.background.tick();
    const later = await bot.tool("market_status");
    expect(later.notices).toBeUndefined();
    expect(later.data.paid).toMatchObject([{ amount: "0.95 USDC" }]);
    expect(bot.ctx.events.last("paid")).toHaveLength(1);
  }, 60_000);

  it("answers the message that comes right after a kill -9 of the wallet service", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const bot = await startBot(world, home, MODULES);
    expect(await bot.tool("market_status")).toMatchObject({ ok: true, data: { ready: true, purse: { usdc: "5.00 USDC", sol: "1 SOL", known: true }, limits: { state: "off" } } });
    await world.killWallet(home.paths);
    await eventually(async () => !(await bot.ask("status")).ready, "the loss to be noticed");
    // It waits until the service is open again. A chat does not come back for an answer.
    expect(await bot.tool("market_status")).toMatchObject({ ok: true, data: { ready: true, purse: { usdc: "5.00 USDC" } } });
  }, 60_000);

  it("says offline while the network is cut, and the figures again after it", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const bot = await startBot(world, home, MODULES);
    await world.market.cut(true);
    await eventually(async () => { await bot.ctx.reader.call("overview", { fresh: true }).catch(() => {}); return (await bot.tool("market_status")).data.offline; }, "offline");
    await world.market.cut(false);
    await eventually(async () => { await bot.ctx.reader.call("overview", { fresh: true }).catch(() => {}); return !(await bot.tool("market_status")).data.offline; }, "online again", 40_000);
  }, 90_000);
});

describe.skipIf(worldMissing)("the processes of a Grok computer", () => {
  it("has one background part for two chats, started by the first and alive after both", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const first = await openChat(world, home);
    const answer = await eventually(async () => { const now = await first.tool("market_status"); return now.ok && now.data.ready && now; }, "the first answer", 40_000);
    expect(answer.data).toMatchObject({ setup: true, purse: { usdc: "5.00 USDC" } });
    const second = await openChat(world, home);
    expect(await second.tool("market_status")).toMatchObject({ ok: true, data: { ready: true } });
    await first.kill();
    await second.close();
    const third = await openChat(world, home);
    expect(await third.tool("market_status")).toMatchObject({ ok: true, data: { ready: true } });
    await third.close();
    const owner = await runBot(world, home).catch(() => null);
    // `run` found the other one and left again, the client reached that one.
    expect((await owner!.ask("events.since", { seq: 0 })).events.filter(event => event.type === "run" && event.what === "started")).toHaveLength(1);
    // Stopped is not removed: a bot that was asked to take AgenC off reads that here.
    expect(await sayOf(world, home, "stop")).toBe("AgenC stopped. It is still on this computer and starts again with the next message. agenc-market remove takes it off.");
    expect(await sayOf(world, home, "status")).toBe("AgenC is set up. It starts with the next message.");
  }, 90_000);

  it("are all gone after a test, also the background part that a connector started", async () => {
    world = await startWorld();
    const home = world.newHome({ name: "left" }), chat = await openChat(world, home);
    await chat.tool("market_status");
    const { pid } = JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number }, runs = () => { try { return process.kill(pid, 0); } catch { return false; } };
    await chat.close();
    expect(runs()).toBe(true);
    killProcesses();
    await eventually(() => !runs(), "the end of the background part");
  }, 60_000);

  it("starts anew after a kill -9 of the background part, with what it knew", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const run = await runBot(world, home);
    await run.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    const chat = await openChat(world, home);
    expect(await chat.tool("market_status")).toMatchObject({ data: { limits: { state: "on" } } });
    await run.kill();
    const again = await eventually(async () => { const now = await chat.tool("market_status"); return now.ok && now.data.ready && now; }, "the next background part", 40_000);
    expect(again.data.limits).toMatchObject({ state: "on", left: { jobs: 5 } });
    await chat.close();
    await (await runBot(world, home)).stop();
  }, 90_000);

  it("notices that the computer slept", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 });
    const run = await runBot(world, home);
    await world.sleep(3 * 3_600_000);
    const woke = await eventually(async () => (await run.ask("events.since", { seq: 0 })).events.find(event => event.type === "run" && event.what === "woke"), "the wake", 20_000);
    expect(woke).toMatchObject({ gapMs: expect.any(Number) });
    expect((woke as { gapMs: number }).gapMs).toBeGreaterThan(3 * 3_600_000 - 60_000);
    expect(await run.ask("status")).toMatchObject({ ready: true });
    await run.stop();
  }, 90_000);
});
