/** From "take it" to the claim, in the chat: others want the same job, so nothing is asked of the marketplace twice. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunningBot } from "../testing/bot.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf, type Answer } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type Party, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 60_000);

/** A bot that nobody registered yet, and somebody who posts jobs. */
async function scene() {
  world = await startWorld();
  const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), made = await newBot(world, { sol: 0.3, usdc: 9 });
  await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 100_000 });
  return { ...made, buyer, take: (task: string) => made.talk("market_work", { action: "take", task }) };
}
const post = async (buyer: Party, usdc = "1.00") => { const { task } = await buyer.post({ request: "Name one bird of the coast.", usdc }); await new Promise(resolve => setTimeout(resolve, 1_000)); return task!; };
/** How often the claim of a job was quoted. `slow`: each one takes so long. */
function quotes({ ctx: { wallet } }: RunningBot, slow = 0) {
  const call = wallet.call.bind(wallet) as (method: string, ...rest: unknown[]) => Promise<unknown>, seen: string[] = [];
  vi.spyOn(wallet, "call").mockImplementation((async (method: string, params: { action?: string }, ...rest: unknown[]) => {
    const claims = method === "work.quote" && params.action === "claim";
    if (claims && slow) await new Promise(resolve => setTimeout(resolve, slow));
    const said = await call(method, params, ...rest);
    // Right after the registration the service may need some seconds until it answers.
    if (claims) seen.push(method);
    return said;
  }) as unknown as typeof wallet.call);
  return seen;
}
/** Another wallet takes this job. */
async function rival(task: string) {
  const { owner, agentId } = await world.party("rival", { sol: 1, usdc: 5 }, { executor: [process.execPath, "-e", "setTimeout(()=>{},60000)", "{prompt}"] });
  await owner.call("work.choose", { agentId, manual: true });
  await owner.call("work.startManual", { agentId, fundingQuoteId: (await owner.call("work.quoteManual", { agentId })).quoteId });
  const { id } = await eventually(() => owner.call("work.quote", { agentId, task, action: "claim" }), "the rival's quote");
  await owner.call("work.decide", { id, approve: true });
  await eventually(async () => await world.market.count("ClaimTaskWithJobSpec", "rival") === 1, "the rival's claim");
}
const yours = async (take: (task: string) => Promise<Answer>, task: string) => {
  const said: Answer[] = [];
  do said.push(await take(task)); while (said.at(-1)!.data?.state !== "yours" && said.length < 5);
  expect(said.at(-1)!.data?.state, said.map(wordsOf).join("\n")).toBe("yours");
  return said;
};

describe.skipIf(worldMissing)("taking a named job", { timeout: 240_000 }, () => {
  it("asks for its quote once, also for a bot that is registered with the same call", async () => {
    const { bot, buyer, take } = await scene(), task = await post(buyer), seen = quotes(bot);
    await yours(take, task);
    expect(seen).toHaveLength(1);
    expect([await world.market.count("ClaimTaskWithJobSpec", "bot"), bot.ctx.asks.list("open")]).toEqual([1, []]);
  });

  it("keeps the quote for the yes, and makes another one when that comes later than it is good for", async () => {
    const { bot, buyer, take, yes, talk } = await scene(), seen = quotes(bot);
    // The deposit is more than goes without a question.
    const task = await post(buyer, "12.00"), asked = await take(task);
    expect(asked).toMatchObject({ ok: true, data: { state: "asked", figures: { Deposit: expect.stringMatching(/^1\.20 USDC, /) } } });
    expect(seen).toHaveLength(1);
    expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(seen).toHaveLength(1);
    const [{ data: { job } }] = (await yours(take, task)).slice(-1) as [Answer];
    expect(await talk("market_work", { action: "deliver", job, text: "The tern." })).toMatchObject({ ok: true });
    const later = await post(buyer, "12.00"), again = await take(later), before = seen.length;
    await world.sleep(6 * 60_000);
    expect(await yes(again.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(seen.length).toBe(before + 1);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(2);
  });

  it("says that somebody was faster when that happens between the question and the yes, and sends nothing", async () => {
    const { bot, buyer, take, yes } = await scene(), task = await post(buyer, "12.00"), asked = await take(task);
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    await rival(task);
    const late = await yes(asked.data.ask);
    expect(late, wordsOf(late)).toMatchObject({ ok: false, error: "gone", message: expect.stringContaining("Someone else took it. Nothing was sent.") });
    expect([await world.market.count("ClaimTaskWithJobSpec", "bot"), bot.ctx.asks.list("open")]).toEqual([0, []]);
  });

  it("takes the job with the same yes after another one was done in between, and when the claim does not reach the network", async () => {
    const { bot, buyer, take, yes, talk } = await scene(), large = await post(buyer, "12.00"), asked = await take(large);
    expect(asked.data).toMatchObject({ state: "asked" });
    const said = await yours(take, await post(buyer));
    expect(await yes(asked.data.ask)).toMatchObject({ ok: false, error: "busy" });
    expect(await talk("market_work", { action: "deliver", job: said.at(-1)!.data.job, text: "The tern." })).toMatchObject({ ok: true });
    await world.market.dropSends(1, "bot");
    expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect([await world.market.count("ClaimTaskWithJobSpec", "bot"), bot.ctx.asks.list("open")]).toEqual([2, []]);
  });

  it("goes on from where a call ended on a slow connection, and never says that nobody knows what became of it", async () => {
    const { bot, buyer, take } = await scene(), task = await post(buyer), seen = quotes(bot, 55_000);
    const said = await yours(take, task);
    expect(said.length).toBeGreaterThan(1);
    for (const answer of said) expect(answer.ok, wordsOf(answer)).toBe(true);
    expect(wordsOf(said[0]!)).toMatch(/^Still checking this job\. Call market_work with action take again now using the same task only\.$/);
    expect(seen).toHaveLength(1);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  });

  it("pays for no registration when somebody else has the job already, and none for an address where nothing is", async () => {
    const { bot, home, buyer, take } = await scene(), task = await post(buyer), had = await world.market.balance(home.config.bot);
    await rival(task);
    const said = await take(task);
    expect(said).toMatchObject({ ok: false, error: "gone" });
    expect(wordsOf(said)).toMatch(/^This job cannot be taken any more\. .+ So the bot was not registered for it, and nothing was paid\.$/);
    expect(bot.ctx.asks.list("open")).toEqual([]);
    // One that was posted a moment ago may not be there yet, so that is no end.
    const unread = await take("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
    expect(unread).toMatchObject({ ok: false, error: "gone", again: "later" });
    expect(wordsOf(unread)).toMatch(/^This job cannot be read on the marketplace yet\. When it was posted a moment ago, try again in a minute\. /);
    expect([await world.market.count("RegisterAgent", "bot"), await world.market.balance(home.config.bot)]).toEqual([0, had]);
    // A job that is free is what the same bot is registered for.
    await yours(take, await post(buyer));
    expect(await world.market.count("RegisterAgent", "bot")).toBe(1);
  });

  it("keeps the job with the question, so a yes that comes after a restart registers for none that is gone", async () => {
    const { bot, home, buyer, take, talk } = await scene(), task = await post(buyer), had = await world.market.balance(home.config.bot);
    // In a run of a routine nobody is there to name a job, so the registration becomes a question.
    await talk("market_status", { routine: true });
    const { data: { ask } } = await take(task);
    expect(bot.ctx.asks.get(ask)).toMatchObject({ kind: "register", state: "open", data: { task } });
    await bot.stop();
    await rival(task);
    await world.sleep(60_000);
    const again = await startBot(world, home, MODULES), chat = chatWith(world, again);
    await eventually(() => again.background.context(), "the wallet service");
    const said = await chat.yes(ask);
    expect(said).toMatchObject({ ok: false, error: "gone" });
    expect(wordsOf(said)).toMatch(/^This job cannot be taken any more\. .+ So the bot was not registered for it, and nothing was paid\.$/);
    expect([await world.market.count("RegisterAgent", "bot"), await world.market.balance(home.config.bot), again.ctx.asks.list("open")]).toEqual([0, had, []]);
  });

  it("asks about the job that was named last, and a yes to the question before leads to that one", async () => {
    const { bot, buyer, take, talk, yes } = await scene(), first = await post(buyer), second = await post(buyer);
    await talk("market_status", { routine: true });
    const { data: { ask: before } } = await take(first), { data: { ask } } = await take(second);
    expect((await take(second)).data.ask).toBe(ask);
    expect([bot.ctx.asks.get(before)!.state, bot.ctx.asks.get(ask)!.data]).toEqual(["replaced", { task: second }]);
    await rival(first);
    await world.sleep(60_000);
    const led = await yes(before);
    expect(led).toMatchObject({ ok: true, data: { state: "asked", ask } });
    expect(await yes(ask)).toMatchObject({ ok: true, data: { state: "done" } });
    await yours(take, second);
    expect(await world.market.count("RegisterAgent", "bot")).toBe(1);
  });

  it("registers for no job that somebody takes between the figures and the start, nor while it cannot be read", async () => {
    const { bot, home, buyer, take } = await scene(), task = await post(buyer), had = await world.market.balance(home.config.bot), { reader } = bot.ctx, call = reader.call.bind(reader) as (method: string, ...rest: unknown[]) => Promise<object>;
    let after: ((figures: object) => Promise<object>)[] = [async figures => { await rival(task); return figures; }];
    vi.spyOn(reader, "call").mockImplementation((async (method: string, ...rest: unknown[]) => {
      const said = await call(method, ...rest);
      return method === "work.quoteManual" ? (await after.shift()?.(said)) ?? said : said;
    }) as unknown as typeof reader.call);
    const said = await take(task);
    expect(said).toMatchObject({ ok: false, error: "gone" });
    expect(wordsOf(said)).toMatch(/^This job cannot be taken any more\. .+ So the bot was not registered for it, and nothing was paid\.$/);
    expect([await world.market.count("RegisterAgent", "bot"), await world.market.balance(home.config.bot), bot.ctx.asks.list("open")]).toEqual([0, had, []]);

    const next = await post(buyer), registrations: number[] = [];
    const unread = async (figures: object) => ({ ...figures, closed: { task: next, code: "unavailable", message: "Market could not verify this task or simulate the claim. Try again.", retryable: true } });
    after = [unread, unread, async figures => { registrations.push(await world.market.count("RegisterAgent", "bot")); return figures; }];
    await yours(take, next);
    expect([registrations, await world.market.count("RegisterAgent", "bot")]).toEqual([[0], 1]);
  });
});
