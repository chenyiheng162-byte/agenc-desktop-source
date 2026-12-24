/** After a backup came back in the chat: what the bot does next on the marketplace, with the genuine wallet service. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ToolAnswer } from "../contract.js";
import { SOON_MS, TELL } from "../background/chat.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { keepHome, markRestored } from "./testing/restored.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const words = (answer: ToolAnswer): string => answer.ok ? answer.text : answer.message;

describe.skipIf(worldMissing)("a wallet that is looked after in the chat, after its backup came back", () => {
  let world: World;
  beforeAll(async () => { world = await startWorld(); });
  afterEach(() => stopBots());
  afterAll(() => world.close());

  it("works again after one question about the old computer", async () => {
    const home = world.newHome(), start = () => startBot(world, home, MODULES);
    let bot = await start();
    await bot.tool("market_wallet", { action: "show" });
    await world.market.fund(bot.ctx.bot, 0.2);
    await world.market.fundUsdc(bot.ctx.bot, 2);
    await bot.ctx.reader.call("overview", { fresh: true });
    // It worked before: the registration came back with the wallet.
    const say = async (ask: string, answer = "yes") => { await world.sleep(SOON_MS); return bot.tool("market_answer", { ask, answer }); };
    const next = () => bot.tool("market_work", { action: "next" });
    const limits = await next();
    expect(words(limits)).toContain("Let your bot do this alone?");
    await say(limits.data.ask, "no");
    await bot.stop();
    markRestored(home, world.now());
    bot = await start();
    await eventually(() => bot.background.context(), "the wallet service");

    const asked = await next();
    expect(words(asked)).toBe("The bot may not take paid jobs yet, that needs a yes once.\n" +
      "Let your bot work on this computer again?\n" +
      `Your wallet came back from its backup: ${/came back from its backup: (.+)/.exec(words(asked))?.[1]}\n` +
      "What a yes allows: your bot takes jobs and orders here again, inside your limits\nTogether: nothing\n" +
      "Before you say yes: the old computer must be gone. Two computers with the same wallet would do the same work twice and could lose its deposits.\n" +
      TELL(asked.data.ask));
    // Without a yes it stays so.
    expect(words(await say(asked.data.ask, "no"))).not.toContain("again");
    await world.sleep(3 * 60_000);
    const once = await next();
    expect(words(once)).toContain("Let your bot work on this computer again?\n");
    expect(await say(once.data.ask)).toMatchObject({ ok: true, data: { state: "done" },
      text: "Your bot works on this computer again. Go on with what the person wanted: call the same tool once more." });
    expect(words(await next())).toMatch(/^No limits for paid work are set\. .*\nLet your bot do this alone\?\n/);
  });

  it("says of each job from when it is, promises nothing, and tells what became of them after the word about the old computer", async () => {
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), { home, bot, talk } = await newBot(world, { sol: 0.3, usdc: 5 }, { name: "yesterday" });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 100_000 });
    const handedIn = async (request: string) => {
      const job = await buyer.post({ request, usdc: "1.00" });
      const mine = await eventually(async () => { const said = await talk("market_work", { action: "take", task: job.task! }); return said.data?.state === "yours" && said; }, "the job", 60_000);
      expect(await talk("market_work", { action: "deliver", job: mine.data.job, text: "The tern." })).toMatchObject({ ok: true });
      return { id: job.id, job: mine.data.job as string };
    };
    const paid = await handedIn("Name one bird of the coast."), waiting = await handedIn("Name one bird of the hills.");
    await bot.stop();
    const bringBack = keepHome(home, `${home.paths.home}-kept`);
    expect((await buyer.approve(paid.id)).status).toBe("paid");
    bringBack();
    markRestored(home, world.now());
    const again = await startBot(world, home, MODULES), chat = chatWith(world, again), jobs = async () => new Map((await chat.talk("market_status")).data.jobs.map((row: { job: string }) => [row.job, row]));
    await eventually(() => again.background.context(), "the wallet service");
    const told = await chat.talk("market_status"), then = { state: expect.stringMatching(/^with the buyer when the backup was made, .+ UTC$/), next: expect.stringContaining("asks about the old computer"), busy: false, deliverBy: null };
    expect(told.data.jobs).toContainEqual(expect.objectContaining({ job: waiting.job, ...then }));
    for (const row of told.data.jobs) expect(row).toMatchObject(row.job === waiting.job ? then : { job: paid.job, state: expect.stringMatching(/^(?:with the buyer when the backup was made|paid)/) });
    expect(words(told)).not.toContain("paid by itself");
    expect(words(await chat.talk("market_work", { action: "list" }))).toContain('"Name one bird of the hills", with the buyer when the backup was made, ');
    // After the word it is as the marketplace says.
    const asked = await chat.talk("market_work", { action: "next" });
    expect(words(asked)).toContain("Let your bot work on this computer again?\n");
    expect(await chat.yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    await eventually(async () => !(await jobs()).has(paid.job), "the payment", 60_000);
    expect((await jobs()).get(waiting.job)).toMatchObject({ state: "with the buyer", next: expect.stringMatching(/^without an answer it is paid by itself after /) });
  });

  it.each([
    ["busy", (who: string, on: boolean) => world.market.busy(on ? 10 * 60_000 : 0, who)],
    ["gone", (who: string, on: boolean) => world.market.cut(on, who)],
  ])("counts that yes also when the network is %s from the question on, and works once it is back", async (name, network) => {
    const { home, bot, talk } = await newBot(world, { sol: 0.2, usdc: 2 }, { name });
    await bot.ctx.reader.call("overview", { fresh: true });
    await talk("market_work", { action: "next" });
    await bot.stop();
    markRestored(home, world.now());
    const again = await startBot(world, home, MODULES), chat = chatWith(world, again);
    await eventually(() => again.background.context(), "the wallet service");
    const asked = await chat.talk("market_work", { action: "next" });
    expect(words(asked)).toContain("Let your bot work on this computer again?\n");
    await network(name, true);
    const said = await chat.yes(asked.data.ask);
    expect(words(said)).toMatch(/^Your bot (?:works|may work) on this computer again\. /);
    expect(said).toMatchObject({ ok: true, data: { state: "done" } });
    await network(name, false);
    // The registration is there still. It costs nothing, so nobody is asked about it.
    await eventually(async () => /Let your bot do this alone\?/.test(words(await chat.talk("market_work", { action: "next" }))), "the question about limits", 60_000);
    expect(await world.market.count("RegisterAgent", name)).toBe(1);
  });
});
