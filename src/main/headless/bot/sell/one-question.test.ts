/**
 * One wish in the chat is one question. After one yes the service is on offer, also while the computer sleeps, the bot may
 * take its orders alone, and nobody is asked for any of that again. With the genuine wallet service on a local chain. The
 * words and every stop in between are in sell.test.ts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { chatWith, type Conversation } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { decideInChat, KEEP_WAITING, TO_BEGIN } from "../words.js";

let world: World, home: BotHome, bot: RunningBot, chat: Conversation, buyer: Party;
/** The wallet service is killed once: this step of the owner was done, and its answer is not out yet. */
let killAfter: string | null = null;
afterEach(async () => { killAfter = null; await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

const HOUR = 3_600_000;
const JOKE = { name: "Joke of the day", summary: "One short joke about a topic you name.", price_usdc: "3.00", needs: ["A topic"], gives: ["One joke as text"] };
const INK = { ...JOKE, name: "Ink Lines", summary: "One line about ink.", price_usdc: "2.00" };
const STAYS = /^The service stays on offer, also while the computer sleeps\. The yes was for its routine too, so see to that now, without asking again\. One routine looks after everything: .+ When not, set it up: every 2 hours, with this instruction, .+ Then call market_sell with action list, which waits until it is on offer, and tell the person\.$/;

async function start({ sol = 0.2, usdc = 3 } = {}): Promise<void> {
  world = await startWorld();
  buyer = await world.party("buyer", { sol: 2, usdc: 50 });
  // As in AgenC Desktop: services in USDC are paid from the main balance.
  await world.market.fundUsdc(buyer.main, 50);
  const fresh = world.newHome();
  home = Object.create(fresh, { open: { value: async (...how: Parameters<BotHome["open"]>) => {
    const link = await fresh.open(...how);
    const call = async (method: string, params: { method?: string; params?: { on?: boolean } }, options?: object) => {
      const said = await link.owner.call(method as never, params as never, options), on = params.params?.on;
      if (method !== "owner.run" || killAfter !== `${params.method}${on === undefined ? "" : on ? " on" : " off"}`) return said;
      killAfter = null;
      await world.killWallet(home.paths);
      throw new WalletClientError("NETWORK", "The connection ended.");
    };
    return Object.create(link, { owner: { value: Object.create(link.owner, { call: { value: call } }) } });
  } } }) as BotHome;
  bot = await startBot(world, home, MODULES);
  chat = chatWith(world, bot);
  // The first message makes the wallet. Then the person sends money to it.
  await chat.talk("market_status");
  await world.market.fund(home.config.bot, sol);
  await world.market.fundUsdc(home.config.bot, usdc);
}
const open = () => bot.ctx.asks.list("open").map(ask => ask.title);
const limits = async () => (await bot.ctx.limits()).limits;
const service = async (name: string) => ((await bot.tool("market_sell", { action: "list" }, "looks")).data.services as { name: string; state: string; why?: string; stays_on?: true; hours: number; price: string }[]).find(row => row.name === name)!;
const live = (name: string) => eventually(async () => (await service(name)).state === "live", `${name} to be on offer`, 60_000);
const found = async (name: string) => (await buyer.owner.call("market.find", { query: name })).services.find(row => row.name === name);
/** One wish and its question. */
async function asks(wish: Record<string, unknown>): Promise<{ text: string; ask: string }> {
  const said = await chat.talk("market_sell", { action: "offer", ...wish });
  expect(said).toMatchObject({ ok: true, data: { state: "asked" } });
  expect(open()).toEqual([`Offer "${String(wish.name)}"`]);
  return { text: said.ok ? said.text : "", ask: said.data.ask as string };
}
/** The one yes, after which nothing waits for the person. */
async function agreed(wish: Record<string, unknown>, says: RegExp | string = STAYS): Promise<string> {
  const { text, ask } = await asks(wish), done = await chat.yes(ask);
  expect(done).toMatchObject({ ok: true, data: { state: "done" }, text: typeof says === "string" ? says : expect.stringMatching(says) });
  expect(open()).toEqual([]);
  return text;
}

describe.skipIf(worldMissing)("one question for putting a service on offer", { timeout: 180_000 }, () => {
  it("is all that a new bot asks, without limits and without a service before, and an order of the night is done and paid", async () => {
    await start();
    expect(await agreed(JOKE)).toMatch(/\nTime to deliver: 8 hours from the order, else the deposit goes to the buyer\nOn offer: also while the bot sleeps\. A routine looks for orders every 2 hours\nDeposit: 0\.30 USDC for each order, back with the delivery\nWithout asking: up to 10 orders until .+, with at most 0\.30 USDC put down for one and 0\.90 USDC together\nTogether: 0\.\d+ SOL\n/);
    expect(await limits()).toMatchObject({ networkLamports: "50000000", buy: null, work: { kinds: ["service"], jobs: 10, perJobCents: 30, totalCents: 90 } });
    // Nobody waits for orders, and nobody has to.
    await live(JOKE.name);
    expect(await found(JOKE.name)).toMatchObject({ price: { units: "3000000" } });
    for (const step of ["RegisterAgent", "CreateServiceListing"]) expect(await world.market.count(step, "bot")).toBe(1);

    await world.sleep(HOUR);
    const job = await buyer.hire((await found(JOKE.name))!.listing, "Cats, please.");
    await world.sleep(HOUR);
    // The routine wakes the bot, in a conversation where nobody answers.
    const run = (name: string, args: Record<string, unknown>) => bot.tool(name, args, "a run");
    const seen = await eventually(async () => { const now = await run("market_status", { routine: true }); return now.data?.order_waits && now; }, "the order in the status", 60_000);
    expect(seen.data.order_waits).toBe(job.task);
    const got = await run("market_work", { action: "take", task: job.task });
    expect(got.data).toMatchObject({ state: "yours", title: JOKE.name, text: "Cats, please." });
    expect(await run("market_work", { action: "deliver", job: got.data.job, text: "My cat reads the news. She is only in it for the paper." })).toMatchObject({ ok: true, data: { state: "sent" } });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await eventually(async () => await world.market.usdc(home.config.bot) === 3_000_000n + 2_850_000n, "the pay");
    expect(open()).toEqual([]);
    // Somebody ordered, so it is still there for the next one.
    await live(JOKE.name);
  });

  it("needs no more money than the bot names at the beginning, up to the first pay", async () => {
    const [sol, usdc] = [/about ([\d.]+) SOL/, /USDC: ([\d.]+) or more/].map(named => Number(named.exec(TO_BEGIN)![1])) as [number, number];
    await start({ sol, usdc });
    await agreed(JOKE);
    await live(JOKE.name);
    const job = await buyer.hire((await found(JOKE.name))!.listing, "Cats, please.");
    const got = await eventually(async () => { const said = await chat.talk("market_work", { action: "take", task: job.task }); return said.data?.state === "yours" && said; }, "the order", 60_000);
    expect(await chat.talk("market_work", { action: "deliver", job: got.data.job, text: "My cat reads the news. She is only in it for the paper." })).toMatchObject({ ok: true, data: { state: "sent" } });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await eventually(async () => await world.market.usdc(home.config.bot) === BigInt(usdc * 1e6) + 2_850_000n, "the pay");
  });

  it("is for the place during a sleep too, when another service has it", async () => {
    await start();
    await agreed(INK);
    await live(INK.name);
    const held = await limits();
    const text = await agreed(JOKE);
    expect(text).toContain(`\nOn offer: also while the bot sleeps. A routine looks for orders every 2 hours. "${INK.name}" is then on offer only while the bot waits for orders\n`);
    // Enough for both, so the question says nothing about them and nothing of what was used is counted anew.
    expect(text).not.toMatch(/without asking|limits/i);
    expect(await limits()).toEqual(held);
    await live(JOKE.name);
    expect(await service(JOKE.name)).toMatchObject({ stays_on: true });
    expect(await service(INK.name)).toMatchObject({ state: "away", why: "nobody" });
    expect(await service(INK.name)).not.toHaveProperty("stays_on");
    await eventually(async () => !await found(INK.name), "the other one to be off offer", 40_000);
    // It is there again as soon as somebody waits.
    const leave = bot.ctx.presence.here();
    try { await live(INK.name); } finally { leave(); }
  });

  it.each([
    ["ok but only while you are awake", { stays_on: false }, KEEP_WAITING, "3000000"],
    ["4 USDC", { price_usdc: "4.00" }, STAYS, "4000000"],
  ] as const)("is asked anew for an answer that wants something else: %s", async (_, change, says, units) => {
    await start();
    const { ask } = await asks(JOKE);
    await agreed({ ...JOKE, ...change }, says);
    // Whoever brings a yes to the first one gets nothing for it.
    expect(await chat.yes(ask)).toMatchObject({ ok: false, error: "gone" });
    const leave = "stays_on" in change ? bot.ctx.presence.here() : () => {};
    try { await live(JOKE.name); } finally { leave(); }
    expect(await found(JOKE.name)).toMatchObject({ price: { units } });
    expect(await service(JOKE.name)).toMatchObject("stays_on" in change ? { hours: 1 } : { hours: 8, stays_on: true });
    expect(await world.market.count("CreateServiceListing", "bot")).toBe(1);
  });

  it("is no answer about other work: whoever wants a job after it is asked the usual question, and the service keeps its orders", async () => {
    await start();
    await agreed(JOKE);
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const question = await chat.talk("market_work", { action: "next", wait_seconds: 5 });
    expect(question).toMatchObject({ ok: true, data: { state: "asked" }, text: expect.stringMatching(/^The limits are only for orders of the bot's own service\. With these the bot finds jobs and does them without asking about each one\.\nLet your bot do this alone\?\n/) });
    expect(question.data.figures).toMatchObject({ Work: "up to 10 jobs that pay 0.50 USDC or more. Puts down at most 1.00 USDC for one and 3.00 USDC together. Kinds: answers in words, answers with files, orders for its own services", Buying: "orders nothing" });
    expect(await chat.yes(question.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await chat.talk("market_work", { action: "next", wait_seconds: 20 })).toMatchObject({ ok: true, data: { state: "yours", task: job.task } });
    expect((await limits())!.work!.kinds).toContain("service");
    expect(open()).toEqual([]);
  });

  it.each(["earn.offer", "limits.set", "earn.keepOnOffer off", "earn.keepOnOffer on"])("goes on by itself after the wallet service was killed in the middle of the yes, right after %s", async step => {
    await start();
    await agreed(INK);
    await live(INK.name);
    await chat.talk("market_wallet", { action: "limits_off" });
    const { ask } = await asks(JOKE);
    killAfter = step;
    expect(await chat.yes(ask)).toMatchObject({ ok: true, data: { state: "unknown" } });
    expect(killAfter).toBeNull();
    await eventually(() => bot.ctx.asks.get(ask)?.state === "done", "the rest of the yes", 60_000);
    // The same yes once more says how it ended, and does nothing.
    expect(await chat.yes(ask)).toMatchObject({ ok: true, data: { state: "done" }, text: expect.stringMatching(STAYS) });
    await live(JOKE.name);
    expect(await service(JOKE.name)).toMatchObject({ stays_on: true });
    expect(await service(INK.name)).not.toHaveProperty("stays_on");
    expect(await limits()).toMatchObject({ work: { kinds: ["service"], jobs: 10, perJobCents: 30, totalCents: 90 } });
    expect(await world.market.count("CreateServiceListing", "bot")).toBe(2);
    expect(open()).toEqual([]);
  });
});
