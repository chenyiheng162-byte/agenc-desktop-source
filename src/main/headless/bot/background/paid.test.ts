/** Pay that comes without its buyer: one pays and never comes back, one never answers and the review time passes. */
import { rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Notice } from "../contract.js";
import { prepareFolders } from "../paths.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type PostInput, type World } from "../testing/world.js";
import { firstLine } from "../testing/words.js";

let world: World, buyer: Party, home: BotHome, bot: RunningBot, heard: Notice[];
afterEach(async () => { await stopBots(); await world?.close(); }, 40_000);

/** One call as a connector makes it: what an answer brings is told, and counts as said. */
async function tool(name: string, args?: Record<string, unknown>) {
  const answer = await bot.tool(name, args), notices = answer.notices ?? [];
  heard.push(...notices);
  await bot.ask("notice.shown", { ids: notices.map(notice => notice.id) });
  return answer;
}
/** The bot takes the only job there is and hands it in. */
async function delivered(input: Partial<PostInput> = {}): Promise<{ jobId: string; before: bigint }> {
  heard = [];
  world = await startWorld({ keepLogs: !!process.env.BOT_LOG });
  [buyer, home] = await Promise.all([world.party("buyer", { sol: 3, usdc: 50 }), world.enrolledHome({ sol: 1, usdc: 5 })]);
  bot = await startBot(world, home, MODULES, { log: !!process.env.BOT_LOG });
  await bot.mayWork(sampleLimits(world.now()));
  const before = await world.market.usdc(home.config.bot);
  const job = await buyer.post({ request: "Write one line about salt.", usdc: "1.00", ...input });
  const got = await eventually(async () => { const answer = await tool("market_work", { action: "next", wait_seconds: 5 }); return answer.data?.state === "yours" && answer; }, "a job in hand", 40_000);
  expect(await tool("market_work", { action: "deliver", job: got.data.job, text: "Salt is the sea that stayed." })).toMatchObject({ ok: true, data: { state: "sent" } });
  return { jobId: job.id, before };
}
async function toldOnce(before: bigint) {
  await eventually(async () => { await tool("market_status"); return heard.some(notice => notice.kind === "paid"); }, "the notice of the pay", 60_000);
  expect(await world.market.usdc(home.config.bot)).toBe(before + 950_000n);
  // Some more looks, and a new start, say nothing again.
  for (let i = 0; i < 3; i++) await bot.background.tick();
  await bot.stop();
  bot = await startBot(world, home, MODULES);
  await bot.background.tick();
  const { data } = await tool("market_status");
  expect(heard.filter(notice => notice.kind === "paid").map(notice => firstLine(notice.text))).toEqual(['Payment received: 0.95 USDC for "Write one line about salt". It is final.']);
  expect(data.paid).toMatchObject([{ way: "received", amount: "0.95 USDC" }]);
  expect(data.jobs).toEqual([]);
}

describe.skipIf(worldMissing)("pay without its buyer", { timeout: 150_000 }, () => {
  it("comes from one who pays and never comes back", async () => {
    const { jobId, before } = await delivered();
    expect((await buyer.approve(jobId)).status).toBe("paid");
    // Nobody closes the finished job on the marketplace.
    await buyer.kill();
    await toldOnce(before);
  });
  it("comes by itself when the review time passed without a word, while the computer slept", async () => {
    const { before } = await delivered({ reviewSeconds: 3_600 });
    await buyer.kill();
    await world.sleep(2 * 3_600_000);
    await toldOnce(before);
    expect(await world.market.count("AcceptTaskResult", "buyer")).toBe(0);
  });
  it("is not told again when the wallet came to a new computer, and what was not final yet is told there once", async () => {
    const { jobId, before } = await delivered();
    expect((await buyer.approve(jobId)).status).toBe("paid");
    await toldOnce(before);
    // Nobody has a new computer within a minute.
    await world.sleep(2 * 3_600_000);
    // A second job is paid, and the network has not made it final when the old computer is gone.
    const job = await buyer.post({ request: "Write one line about pepper.", usdc: "1.00" });
    const got = await eventually(async () => { const answer = await tool("market_work", { action: "next", wait_seconds: 5 }); return answer.data?.state === "yours" && answer; }, "the second job", 40_000);
    expect(await tool("market_work", { action: "deliver", job: got.data.job, text: "Pepper is a small argument." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await world.market.finalize(false);
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await eventually(async () => (await bot.ctx.reader.call("activity.list", {})).activity.filter(row => row.kind === "earned").length === 2, "the second pay in the wallet");
    await bot.stop();
    // A backup holds the wallet and none of the bot's own notes.
    rmSync(dirname(home.paths.events), { recursive: true, force: true });
    prepareFolders(home.paths);
    writeFileSync(home.paths.takeJobs, '{"takeJobsFromOthers":true}\n', { mode: 0o600 });
    heard = [];
    bot = await startBot(world, home, MODULES);
    for (let i = 0; i < 4; i++) { await bot.background.tick(); await tool("market_status"); }
    expect(heard.filter(notice => notice.kind === "paid")).toEqual([]);
    await world.market.finalize(true);
    await eventually(async () => { await bot.background.tick(); await tool("market_status"); return heard.some(notice => notice.kind === "paid"); }, "the notice of the second pay", 60_000);
    for (let i = 0; i < 3; i++) { await bot.background.tick(); await tool("market_status"); }
    expect(heard.filter(notice => notice.kind === "paid").map(notice => firstLine(notice.text))).toEqual(['Payment received: 0.95 USDC for "Write one line about pepper". It is final.']);
  });
});
