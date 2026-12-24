/** Paid work with the programs as a Grok computer runs them: the connector, the background part and the wallet service, each killed in the middle. */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { keepHome, markRestored } from "../owner/testing/restored.js";
import { prepareFolders } from "../paths.js";
import { killProcesses, openChat, runBot, type Chat } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { firstLine } from "../testing/words.js";

let world: World | undefined;
afterEach(async () => { killProcesses(); await world?.close(); world = undefined; }, 40_000);

/** A bot after setup, registered and with limits. Nothing runs. */
async function ready(): Promise<{ home: BotHome; buyer: Party }> {
  world = await startWorld();
  const [buyer, home] = await Promise.all([world.party("buyer", { sol: 3, usdc: 50 }), world.enrolledHome({ sol: 0.4, usdc: 5 })]);
  const run = await runBot(world, home);
  await run.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
  const asked = await run.ask("tool.call", { name: "market_work", args: { action: "next" }, session: "setup", call: "1" });
  await run.yes((asked.data as { ask: string }).ask);
  await run.stop();
  return { home, buyer };
}
/** A chat that asks again for as long as the answer says that this helps. */
const ask = (chat: Chat, args: Record<string, unknown>) => eventually(async () => {
  const said = await chat.tool("market_work", args);
  if (said.ok && said.data?.state !== "taking") return said;
  await delay(700);
  return null;
}, `an answer to ${args.action}`, 60_000);
const killRun = (home: BotHome) => process.kill((JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number }).pid, "SIGKILL");

describe.skipIf(worldMissing)("two conversations through one connector", () => {
  it("get two jobs and never the same one, and each goes on with its own after the connector was started again", async () => {
    const { home, buyer } = await ready();
    for (const request of ["Name one bird of the coast.", "Name one fish of the sea."]) await buyer.post({ request, usdc: "1.00" });
    const [a, b] = ["a1".repeat(32), "b2".repeat(32)];
    let chat = await openChat(world!, home);
    const next = (conversation?: string) => ask({ ...chat, tool: (name, args) => chat.tool(name, args, conversation) }, { action: "next", wait_seconds: 20 });
    const first = await next(a);
    expect(first.data.state).toBe("yours");
    // One job at a time: the others wait until it is handed in. Without a name it is a third conversation.
    for (const other of [b, undefined, "short"]) expect(await chat.tool("market_work", { action: "next" }, other), String(other)).toMatchObject({ ok: false, error: "busy" });
    await chat.kill();
    chat = await openChat(world!, home);
    expect(await chat.tool("market_work", { action: "next" }, b)).toMatchObject({ ok: false, error: "busy" });
    expect((await next(a)).data).toMatchObject({ state: "yours", job: first.data.job });
    expect((await ask({ ...chat, tool: (name, args) => chat.tool(name, args, a) }, { action: "deliver", job: first.data.job, text: "The tern." })).data.state).toBe("sent");
    const second = await next(b);
    expect(second.data).toMatchObject({ state: "yours" });
    expect(second.data.job).not.toBe(first.data.job);
    expect(await chat.tool("market_work", { action: "next" }, a)).toMatchObject({ ok: false, error: "busy" });
    // The name Grok gave stands in no file and in no log.
    const kept = readdirSync(home.paths.home, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name)));
    expect(kept.length).toBeGreaterThan(3);
    for (const name of [a, b]) expect(kept.some(bytes => bytes.includes(name))).toBe(false);
    await chat.close();
  }, 150_000);
});

/** The files of this moment, without what only a running program needs. The answer is a new computer that gets them some minutes later. */
function keepFiles(home: BotHome): () => Promise<Chat> {
  const copy = join(world!.dir, "earlier");
  execFileSync("cp", ["-a", home.paths.home, copy]);
  for (const name of ["run", ...readdirSync(copy, { recursive: true, encoding: "utf8" }).filter(name => /lock$/.test(name))]) rmSync(join(copy, name), { recursive: true, force: true });
  return async () => {
    await world!.sleep(6 * 60_000);
    rmSync(home.paths.home, { recursive: true, force: true });
    execFileSync("cp", ["-a", copy, home.paths.home]);
    prepareFolders(home.paths);
    return openChat(world!, home);
  };
}
const allGone = async (home: BotHome, chat: Chat) => { killRun(home); await world!.killWallet(home.paths); await chat.kill(); };

describe.skipIf(worldMissing)("a computer that was replaced", () => {
  it("has the job again that was taken after its files were copied, hands it in for the deposit, and takes no other before", async () => {
    const { home, buyer } = await ready();
    const newComputer = keepFiles(home);
    const usdc = () => world!.market.usdc(home.config.bot), before = await usdc();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    let chat = await openChat(world!, home);
    const got = await ask(chat, { action: "next", wait_seconds: 20 });
    expect(got.data).toMatchObject({ state: "yours", text: "Name one bird of the coast." });
    await allGone(home, chat);
    await buyer.post({ request: "Name one fish of the coast.", usdc: "2.00" });
    // Its programs know nothing of the job.
    chat = await newComputer();
    const again = await ask(chat, { action: "next", wait_seconds: 20 });
    expect(again.data).toMatchObject({ state: "yours", job: got.data.job, text: "Name one bird of the coast." });
    expect(await world!.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
    expect((await ask(chat, { action: "deliver", job: got.data.job, text: "The tern." })).data.state).toBe("sent");
    expect(await usdc()).toBe(before);
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await chat.close();
  }, 200_000);

  it("tells the pay once when the job was handed in and paid after its files were copied, and never that it was lost", async () => {
    const { home, buyer } = await ready();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    let chat = await openChat(world!, home);
    const got = await ask(chat, { action: "next", wait_seconds: 20 });
    // In the copy the job is in hand.
    await allGone(home, chat);
    const newComputer = keepFiles(home);
    chat = await openChat(world!, home);
    expect((await ask(chat, { action: "deliver", job: got.data.job, text: "The tern." })).data.state).toBe("sent");
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await allGone(home, chat);
    chat = await newComputer();
    const told: string[] = [];
    const hear = async () => { told.push(...((await chat.tool("market_status")).notices ?? []).map(notice => notice.text)); return told.some(text => /^Payment received/.test(text)); };
    await eventually(hear, "the receipt", 60_000);
    await delay(2_000);
    await hear();
    // The yes of the beginning may come again: it depends on the second of the copy whether that had been told by then.
    expect(told.filter(text => !text.startsWith("You said yes: ")).map(firstLine)).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
    expect(await world!.market.count("SubmitTaskResult", "bot")).toBe(1);
    await chat.close();
  }, 200_000);
});

describe.skipIf(worldMissing).each([["a copy of its files", false], ["a backup", true]] as const)("a wallet that comes back from %s made before its registration", (_from, restored) => {
  it("keeps that registration, pays for none, and has its job in hand again after one yes", async () => {
    world = await startWorld();
    const { market } = world;
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 3, usdc: 50 }), world.enrolledHome({ sol: 0.4, usdc: 5 })]);
    // As most people do it: the copy first, then the yes and the first job.
    const back = keepHome(home, join(world.dir, "earlier"));
    let run = await runBot(world, home), calls = 0;
    const work = (action: string, args: object = {}) => run.ask("tool.call", { name: "market_work", args: { action, ...args }, session: "chat", call: String(++calls) }) as Promise<any>;
    const page = async (id: string) => JSON.stringify((await run.ask("asks.quote", { id })).quote);
    await run.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    const first = (await work("next")).data.ask;
    expect(await page(first)).toMatch(/"heading":"Register the bot for paid work".*"Deposit for taking jobs","value":"0\.01\d* SOL, stays with the marketplace/);
    await run.yes(first);
    const before = await market.usdc(home.config.bot);
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await eventually(async () => { const now = await work("next", { wait_seconds: 20 }); return now.data?.state === "yours" && now; }, "the job", 60_000);
    await run.kill();
    await world.killWallet(home.paths);
    // Everything was signed long before the computer was replaced.
    await world.sleep(6 * 60_000);
    back();
    prepareFolders(home.paths);
    if (restored) markRestored(home, world.now());
    const sol = await market.balance(home.config.bot);
    run = await runBot(world, home);
    const asked = await work("next");
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(asked.text).not.toMatch(/regist/i);
    const shown = await page(asked.data.ask);
    expect(shown).not.toMatch(/regist/i);
    expect(shown).toContain(restored ? '"total":"nothing"' : '"Deposit for taking jobs","value":"paid already"');
    await run.yes(asked.data.ask);
    const again = await eventually(async () => { const now = await work("next", { wait_seconds: 5 }); return now.data?.state === "yours" && now; }, "the same job", 90_000);
    expect(again.data).toMatchObject({ job: got.data.job, text: "Name one bird of the coast." });
    // No second deposit: what the bot has in SOL went down by nothing.
    expect(await market.balance(home.config.bot)).toBe(sol);
    await eventually(async () => (await work("deliver", { job: again.data.job, text: "The tern." })).data?.state === "sent", "the delivery", 60_000);
    expect(await market.usdc(home.config.bot)).toBe(before);
    expect((await buyer.approve(job.id)).status).toBe("paid");
    for (const step of ["RegisterAgent", "ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await market.count(step, "bot"), step).toBe(1);
    await run.stop();
  }, 200_000);
});

describe.skipIf(worldMissing)("K: kill -9", () => {
  it("of the background part with the job in hand, and right after the work was handed in: one claim, one delivery, one receipt", async () => {
    const { home, buyer } = await ready();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    let chat = await openChat(world!, home);
    const got = await ask(chat, { action: "next", wait_seconds: 20 });
    expect(got.data).toMatchObject({ state: "yours", text: "Name one bird of the coast." });
    killRun(home);
    expect((await ask(chat, { action: "read", job: got.data.job })).data).toMatchObject({ state: "yours", job: got.data.job });
    // The answer to the delivery is lost with the process that would have given it.
    const cut = chat.tool("market_work", { action: "deliver", job: got.data.job, text: "The tern." }).catch(() => null);
    await eventually(() => world!.market.count("SubmitTaskResult", "bot"), "the delivery", 30_000);
    killRun(home);
    await cut;
    await chat.kill();
    chat = await openChat(world!, home);
    expect((await ask(chat, { action: "deliver", job: got.data.job, text: "The tern." })).data.state).toBe("sent");
    await buyer.approve(job.id);
    const told: string[] = [];
    await eventually(async () => {
      const { notices = [] } = await chat.tool("market_status");
      told.push(...notices.filter(notice => notice.kind === "paid").map(notice => notice.text));
      return told.length > 0;
    }, "the receipt", 40_000);
    await delay(2_000);
    told.push(...((await chat.tool("market_status")).notices ?? []).filter(notice => notice.kind === "paid").map(notice => notice.text));
    expect(told.map(firstLine)).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await world!.market.count(step, "bot"), step).toBe(1);
    await chat.close();
  }, 150_000);

  it("of the wallet service in the middle of the claim: the job is ours once, or not at all", async () => {
    const { home, buyer } = await ready();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const chat = await openChat(world!, home);
    const first = ask(chat, { action: "next", wait_seconds: 20 });
    await eventually(() => world!.market.count("ClaimTaskWithJobSpec", "bot"), "the claim", 30_000);
    await world!.killWallet(home.paths);
    const got = await first;
    expect(got.data.state).toBe("yours");
    expect((await ask(chat, { action: "deliver", job: got.data.job, text: "The tern." })).data.state).toBe("sent");
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await world!.market.count(step, "bot"), step).toBe(1);
    await chat.close();
  }, 150_000);
});
