/**
 * Update and remove with a genuine job in hand: the wallet service of agenc-protocol on a local chain, its own reader of
 * the job journal, the shipped command, and the background part as the process a Grok computer runs.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SOON_MS } from "../background/chat.js";
import { guard } from "../background/run.js";
import type { BotContext, BotModule } from "../contract.js";
import { MODULES } from "../registry.js";
import { killProcesses, openChat, runBot, startBot, stopBots } from "../testing/bot.js";
import { protocolDir, worldMissing } from "../testing/build.js";
import { program } from "../testing/program.js";
import { eventually, sampleLimits, startWorld, type BotHome, type World } from "../testing/world.js";
import { backgroundOf } from "./background.js";
import { archiveOf, releasePage } from "./package.fixture.js";
import { placesIn, type Places } from "./places.js";
import { archiveName } from "./release.js";
import { install, remove, update, type Setup } from "./setup.js";

const walletCli = join(protocolDir, "packages/agenc-wallet/dist/cli.js");
const quiet: BotModule = { name: "quiet", tools: MODULES.find(module => module.name === "status")!.tools, pace: () => "quick" };

let world: World, page: ReturnType<typeof releasePage> | undefined, setup: Setup | undefined;
afterEach(async () => {
  await stopBots();
  if (setup && existsSync(setup.places.current)) await setup.background.stop().catch(() => {});
  killProcesses();
  await page?.close();
  await world?.close();
  page = setup = undefined;
}, 60_000);

/** A version whose program is the one of this checkout, with the local chain behind it. */
async function versionFiles(home: BotHome): Promise<Record<string, string>> {
  const setting = join(home.paths.home, "test-setting.json");
  writeFileSync(setting, JSON.stringify({ command: world.setting(home.name, home.paths), standIn: join(home.paths.home, "stand-in.json") }));
  return {
    "agenc-market": readFileSync(join(import.meta.dirname, "../../../../../packaging/bot/agenc-market"), "utf8"),
    "agenc-market.mjs": `process.env.AGENC_TEST_SETTING = ${JSON.stringify(setting)};\nawait import(${JSON.stringify(pathToFileURL(await program("testing/start.ts")).href)});\n`,
    // The genuine reader looks where the main network's records are. The test's are the same, in the folder of the local chain.
    "service.mjs": `import { execFileSync } from "node:child_process"; import { cpSync, mkdtempSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const [, , command, , data, ...more] = process.argv, copy = mkdtempSync(join(tmpdir(), "agenc-journal-"));
try { cpSync(join(data, "practice"), join(copy, "mainnet"), { recursive: true, filter: file => !/\\.sock$|sqlite/.test(file) });
  process.stdout.write(execFileSync(process.execPath, [${JSON.stringify(walletCli)}, command, "--data-dir", copy, ...more])); } finally { rmSync(copy, { recursive: true, force: true }); }\n`,
    "setup.mjs": "",
  };
}

async function installed(home: BotHome): Promise<{ places: Places; setup: Setup; get(version: string): Promise<{ ok: boolean; lines: readonly string[] }> }> {
  const root = join(world.dir, "computer");
  mkdirSync(root, { recursive: true });
  const places = placesIn(root, home.paths.home);
  page = releasePage();
  await page.listen();
  const files = await versionFiles(home);
  for (const version of ["0.1.39", "0.1.40"]) page.publish(version, archiveOf(version, root, files));
  setup = { places, feed: page.feed, node: process.execPath, background: backgroundOf(places, process.execPath), tryParts: async () => ["market_answer"],
    hasWallet: () => existsSync(home.paths.config), keepsPassphrase: () => existsSync(home.paths.ownerKey), tell() {} };
  const now = setup;
  return { places, setup: now, async get(version) {
    const archive = page!.files.get(`download/v${version}/${archiveName(version)}`)!;
    const work = join(places.programs, ".download.x");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "archive"), archive);
    archiveOf(version, work, files);
    const { renameSync } = await import("node:fs");
    renameSync(join(work, "make-" + version, "agenc-market"), join(work, "agenc-market"));
    return install(now, work, createHash("sha256").update(archive).digest("hex"));
  } };
}

async function claim({ agentId, wallet }: BotContext, task: string) {
  await eventually(async () => (await wallet.call("work.list", { agentId, task, scopedWork: true })).jobs.length > 0, "the job on the list");
  const quote = await wallet.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  await guard(wallet, "work.apply", { id: quote.id });
  await eventually(async () => (await wallet.call("work.list", { agentId, scopedWork: true })).held, "the claim");
}
async function deliver({ agentId, wallet }: BotContext, task: string, text: string) {
  const held = await eventually(async () => (await wallet.call("work.list", { agentId, scopedWork: true })).held, "the claim");
  const { hash } = await wallet.call("work.write", { agentId, task, text, claimId: held.claimId });
  const quote = await wallet.call("work.quote", { agentId, task, action: "submit", expectedResultHash: hash, scopedWork: true });
  await guard(wallet, "work.apply", { id: quote.id });
  await eventually(async () => !(await wallet.call("work.list", { agentId, scopedWork: true })).held, "the delivery");
}

const OPEN = "The bot has a paid job in hand.";

describe.skipIf(worldMissing || !existsSync(walletCli))("a computer with a job in hand", () => {
  it("is updated only after the delivery, and the pay is told once by the new version", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 20 }), world.enrolledHome({ sol: 0.4, usdc: 5 })]);
    const { setup, get } = await installed(home);
    expect((await get("0.1.39")).ok).toBe(true);
    let bot = await startBot(world, home, [quiet]);
    await bot.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Write one friendly sentence about a harbour.", usdc: "1.00" });
    await claim(bot.ctx, job.task!);
    await bot.stop();

    await setup.background.start();
    const { pid } = JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number };
    expect(await update(setup)).toEqual({ ok: false, lines: [OPEN, "Nothing was changed. Run this again when it is done."] });
    expect(JSON.parse(readFileSync(home.paths.alive, "utf8")).pid).toBe(pid);
    expect((await remove(setup)).lines[0]).toBe(OPEN);
    await setup.background.stop();

    bot = await startBot(world, home, [quiet]);
    await deliver(bot.ctx, job.task!, "The harbour smiles at every boat that comes home.");
    await bot.stop();
    await setup.background.start();
    expect(await update(setup)).toMatchObject({ ok: true, lines: ["AgenC 0.1.40 is installed and running.", "Your wallet and its records were not touched.", expect.stringMatching(/^AgenC 0\.1\.39 is kept\./)] });
    expect((await remove(setup)).lines[0]).toBe("A delivered job is not paid yet. Without AgenC nobody collects the pay when the buyer does not answer.");

    const run = await runBot(world, home);
    expect(await run.ask("status")).toMatchObject({ setup: true, ready: true, limits: { state: "on" } });
    await buyer.approve(job.id);
    const ask = () => run.ask("tool.call", { name: "market_status", args: {}, call: String(Math.random()), session: "chat" });
    const told: { id: string; kind: string; text: string }[] = [];
    await eventually(async () => told.push(...(await ask()).notices ?? []) > 0 && told.some(({ kind }) => kind === "paid"), "the notice of the pay", 30_000);
    // The quiet bot took the job without a note in the book of jobs, as after a folder that came back older. That is said first.
    expect(told).toMatchObject([{ kind: "attention", text: expect.stringMatching(/^The bot holds the job /) }, { kind: "paid", text: expect.stringMatching(/^Payment received: 0\.95 USDC/) }]);
    await run.ask("notice.shown", { ids: told.map(notice => notice.id) });
    expect((await ask()).notices).toBeUndefined();
    expect(await world.market.count("claim_task_with_job_spec", "bot")).toBeLessThanOrEqual(1);
  }, 120_000);

  it("keeps the job when the program is removed all the same, and delivers it after a new install", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 20 }), world.enrolledHome({ sol: 0.4, usdc: 5 })]);
    const { places, setup, get } = await installed(home);
    await get("0.1.39");
    let bot = await startBot(world, home, [quiet]);
    await bot.mayWork(sampleLimits(world.now()));
    const job = await buyer.post({ request: "Write one friendly sentence about a lighthouse.", usdc: "1.00" });
    await claim(bot.ctx, job.task!);
    await bot.stop();
    await setup.background.start();

    expect(await remove(setup, true)).toMatchObject({ ok: true, lines: ["AgenC was removed from this computer.",
      `Your wallet was not deleted. It stays in ${places.state}`, expect.any(String), expect.any(String)] });
    expect(existsSync(places.programs)).toBe(false);
    expect(existsSync(home.paths.config)).toBe(true);
    expect((await get("0.1.40")).ok).toBe(true);
    bot = await startBot(world, home, [quiet]);
    await deliver(bot.ctx, job.task!, "The lighthouse winks at every ship in the dark.");
    await buyer.approve(job.id);
    await eventually(async () => (await bot.ctx.reader.call("activity.list", {})).activity.some(row => row.kind === "earned"), "the pay");
  }, 120_000);
});

describe.skipIf(worldMissing || !existsSync(walletCli))("a computer with a wallet that is looked after in the chat", () => {
  it("has it with the first message, and the same chat goes on with the same wallet after an update", async () => {
    world = await startWorld();
    const home = world.newHome(), { ownerKey, machineKey, config, alive } = home.paths;
    const { places, setup, get } = await installed(home);
    expect((await get("0.1.39")).lines.slice(-3).join(" ")).toMatch(/^Then tell the person that AgenC is ready and end your turn\. .* The wallet is made then, by itself\.$/);
    expect(existsSync(config)).toBe(false);

    const chat = await openChat(world, home, places.command);
    const first = await chat.tool("market_wallet", { action: "show" });
    expect(first).toMatchObject({ ok: true, data: { address: home.config.bot } });
    const files = [config, ownerKey, machineKey], kept = files.map(file => readFileSync(file, "utf8")), pid = () => JSON.parse(readFileSync(alive, "utf8")).pid as number;
    const before = pid();

    expect(await update(setup)).toMatchObject({ ok: true, lines: ["AgenC 0.1.40 is installed and running.", "Your wallet and its records were not touched.", expect.stringMatching(/^AgenC 0\.1\.39 is kept\./)] });
    expect(pid()).not.toBe(before);
    expect(await chat.tool("market_wallet", { action: "show" })).toMatchObject({ ok: true, data: { address: home.config.bot } });
    // The kept passphrase opens it for the version that is new.
    const question = await chat.tool("market_wallet", { action: "limits", days: 2, jobs: 2 });
    expect(question).toMatchObject({ ok: true, data: { state: "asked", figures: { Work: expect.stringMatching(/^up to 2 jobs/) } } });
    await pause(SOON_MS + 500);
    expect(await chat.tool("market_answer", { ask: question.data.ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(files.map(file => readFileSync(file, "utf8"))).toEqual(kept);

    expect(await remove(setup)).toMatchObject({ ok: true, lines: ["AgenC was removed from this computer.", `Your wallet was not deleted. It stays in ${places.state}`, expect.any(String), expect.any(String)] });
    expect(files.map(file => readFileSync(file, "utf8"))).toEqual(kept);
    expect(await chat.tool("market_status")).toMatchObject({ ok: false, message: "AgenC was removed from this computer." });
    await chat.close();
  }, 120_000);
});
