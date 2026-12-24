/** A delivery is sent back, turned down, disputed. An order is cancelled, or nobody delivers and the money comes back. */
import { afterEach, describe, expect, it } from "vitest";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type BotHome, type Party, type World } from "../testing/world.js";
import { statusWords } from "../status/module.js";
import { deskOf, module } from "./module.js";
import { firstLine } from "../testing/words.js";
import { CAME_BACK, hand, handAgain, listener, placed, shown, take, until, waiting, worker, workersJob } from "./testing.js";

let world: World, home: BotHome, other: Party, bot: RunningBot;
afterEach(async () => { await stopBots(); await world?.close(); }, 30_000);

const HOUR = 3_600_000;
const NAMES = { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 };

async function open(): Promise<void> {
  world = await startWorld();
  [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 5 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
  bot = await startBot(world, home, [module]);
}
async function delivered(text: string): Promise<{ order: string; task: string }> {
  const made = await placed(bot, NAMES);
  await take(other, made.task);
  await hand(other, made.task, text);
  await until(bot, made.order, "delivered");
  return made;
}
const money = () => world.market.usdc(home.config.bot);
/**
 * A sleep in which the time of an order ends, and everything a person hears of its end then, whichever answer brings it. They write
 * "at once", or only "later", when all is done. Whoever hears before that it comes back by itself hears the reason with that, and with the money its receipt alone.
 */
async function endOf(order: string, sleep: number, writes: "at once" | "later"): Promise<{ ends: string[]; lines: string[] }> {
  const { lines, ask } = listener(bot);
  await world.sleep(sleep);
  if (writes === "at once") await ask("market_buy", { action: "list" });
  await eventually(() => deskOf(bot.ctx).order(order).receipt === "done", "the end", 90_000);
  expect(bot.ctx.events.last("order").some(event => event.order === order && event.state === "refunded")).toBe(true);
  for (let i = 0; i < 2; i++) await ask("market_buy", { action: "list" });
  // The money itself once, behind that or instead of it, and one receipt.
  const ends = lines.map(line => line.replace(/^1 order is open\. /, "")).filter(line => CAME_BACK.test(line)), money = ends.pop()!;
  expect(money).toMatch(/^Money back: 2\.00 USDC for "Ten names for a cat" is in the bot's wallet again\..*\nReceipt for "Ten names for a cat"\nBack: 2\.00 USDC\n/);
  expect(lines.join("\n").match(/^Receipt for /gm)).toHaveLength(1);
  expect(ends.length).toBeLessThan(writes === "later" ? 1 : 2);
  return { ends: ends.length ? ends : [firstLine(money)], lines };
}

describe.skipIf(worldMissing)("settling an order", { timeout: 180_000 }, () => {
  it("sends a delivery back with the owner's yes, and pays the second one once", async () => {
    await open();
    const { order, task } = await delivered("Smoke\nAsh");
    expect(await bot.tool("market_buy", { action: "changes", order, reason: "short" })).toMatchObject({ ok: false, error: "bad_input" });
    const first = await waiting(bot, "pay");
    const wish = await bot.tool("market_buy", { action: "changes", order, reason: "There are only two names. Please send ten." });
    expect(wish).toMatchObject({ ok: true, data: { state: "asked" } });
    const quote = await shown(bot, wish.data.ask as string);
    expect(quote).toMatchObject({ heading: "Ask for changes to \"Ten names for a cat\"", paidBy: "bot", text: "Smoke\nAsh" });
    expect(quote.line("Your words")).toBe("There are only two names. Please send ten. (Everybody can read this.)");
    expect(await bot.yes(wish.data.ask as string)).toMatchObject({ ask: { state: "done" } });
    expect((await bot.ask("asks.list")).asks.filter(ask => ask.state === "open")).toEqual([]);
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "changes" } });
    expect(await money()).toBe(3_000_000n);

    const ten = Array.from({ length: 10 }, (_, i) => `Name ${i + 1}`).join("\n");
    await handAgain(world, other, task, ten);
    const read = await until(bot, order, "delivered");
    expect(read.data.delivery.text).toBe(ten);
    const second = await waiting(bot, "pay");
    expect(second).not.toBe(first);
    expect((await shown(bot, second)).text).toBe(ten);
    await bot.yes(second);
    expect(await bot.tool("market_buy", { action: "read", order })).toMatchObject({ data: { state: "paid" } });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect(await world.market.count("RequestChanges", "bot")).toBe(1);
  });

  it("stands first in the status as soon as it is there, also before the bot has looked at it", async () => {
    await open();
    const { order, task } = await placed(bot, NAMES);
    await take(other, task);
    const first = async () => statusWords(await bot.ask("status"), world.now()).split("\n")[0];
    expect(await first()).toBe("Nothing new.");
    await hand(other, task, "Smoke");
    await eventually(async () => await first() !== "Nothing new.", "the delivery in the status");
    expect(await first()).toMatch(new RegExp(`^"Ten names for a cat" is delivered and not decided\\. Look now: market_buy with action read and order ${order}\\. Without a decision it is paid by itself on `));
  });

  it("turns a delivery down with the owner's yes, and says once that the money came back", async () => {
    await open();
    const { order } = await delivered("No.");
    const asked = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list of names." });
    const quote = await shown(bot, asked.data.ask as string);
    expect(quote.line("What follows")).toBe("The worker has 72 hours to dispute it with a bond. If nobody does, the money comes back then.");
    expect(await bot.yes(asked.data.ask as string)).toMatchObject({ ask: { state: "done" } });
    const down = await bot.tool("market_buy", { action: "read", order });
    expect(down).toMatchObject({ data: { state: "turned_down", decided_by: expect.any(String) } });
    expect(await money()).toBe(3_000_000n);

    expect((await endOf(order, 73 * HOUR, "at once")).ends).toEqual([expect.stringMatching(/^(?:Nobody disputed that "Ten names for a cat" was turned down\. Your 2\.00 USDC |Money back: 2\.00 USDC )/)]);
    expect(await money()).toBe(5_000_000n);
    expect(await world.market.count("AcceptTaskResult")).toBe(0);
  });

  it("says once that the money is back when nobody can name the transaction, and stops asking the network for it", async () => {
    await open();
    const { reward_usdc: _, ...names } = NAMES;
    const { order, task } = await placed(bot, { ...names, reward_sol: "0.02" });
    await take(other, task);
    await hand(other, task, "No.");
    await until(bot, order, "delivered");
    await bot.yes((await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list of names." })).data.ask as string);
    // This computer has no network when the time to dispute is over, so the other side is the first to end it.
    await world.market.cut(true, "bot");
    await world.sleep(73 * HOUR);
    await eventually(() => world.market.count("ExpireRejectFrozen", "worker"), "the end of the turn-down", 60_000);
    await world.market.forget(true);
    await world.market.cut(false, "bot");
    const { lines, ask } = listener(bot), list = () => ask("market_buy", { action: "list" });
    // Whoever asks for it has it looked up. How soon it is found without that depends on the network, and is not the matter here.
    await eventually(async () => (await ask("market_buy", { action: "read", order })).data?.state === "refunded", "the end", 60_000);
    const looks = async () => (await world.market.calls("bot")).filter(([method]) => /^find.*Signature$/.test(method)).reduce((all, [, times]) => all + times, 0);
    await looks();
    let asked = 0;
    for (let minute = 0; minute < 15; minute += 1) {
      await world.sleep(60_000);
      await list();
      asked += await looks();
    }
    expect(lines.filter(line => CAME_BACK.test(line))).toEqual(["Money back: 0.02 SOL for \"Ten names for a cat\" is in the bot's wallet again."]);
    expect(asked).toBeLessThan(8);
    await world.sleep(60_000);
    await list();
    expect(await looks()).toBe(0);
  });

  it("follows a dispute to the marketplace's decision", async () => {
    await open();
    const { order, task } = await delivered("No.");
    const asked = await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list of names." });
    await bot.yes(asked.data.ask as string);
    await eventually(async () => (await workersJob(other, task)).canDispute, "the worker to be able to dispute");
    await other.decide((await workersJob(other, task)).id, "dispute", "The job asked for names and No is one of them.");
    const seen = await until(bot, order, "disputed");
    expect(seen.ok && seen.text).toMatch(/^The worker disputes that "Ten names for a cat" was turned down\. The marketplace's reviewers decide until /);
    await world.market.ruleOnTurnedDown({ task, payProvider: true });
    await until(bot, order, "paid");
    expect(await money()).toBe(3_000_000n);
  });

  it("cancels an order nobody took, once, and gives the money back", async () => {
    await open();
    const { order } = await placed(bot, NAMES);
    expect(await money()).toBe(3_000_000n);
    const { lines, ask } = listener(bot);
    expect(await ask("market_buy", { action: "cancel", order })).toMatchObject({ ok: true, data: { state: "cancelled" } });
    expect(await money()).toBe(5_000_000n);
    expect(await bot.tool("market_buy", { action: "cancel", order })).toMatchObject({ ok: false, error: "gone" });
    expect(await world.market.count("CancelTask", "bot")).toBe(1);
    await eventually(() => deskOf(bot.ctx).order(order).receipt === "done", "the end", 60_000);
    for (let i = 0; i < 2; i++) await ask("market_buy", { action: "list" });
    // With the answer to that very step, or a moment later. Once.
    for (const what of [/Money back: 2\.00 USDC/g, /^Receipt for "Ten names for a cat"\nBack: 2\.00 USDC\n/gm]) expect(lines.join("\n").match(what)).toHaveLength(1);
  });

  it("does not cancel what somebody works on, and gets the money back when nobody delivers", async () => {
    await open();
    const { order, task } = await placed(bot, NAMES);
    await take(other, task);
    expect(await bot.tool("market_buy", { action: "cancel", order })).toMatchObject({ ok: false, error: "taken" });
    await other.kill();
    const { ends, lines } = await endOf(order, 25 * HOUR, "at once");
    expect(ends).toHaveLength(1);
    // The price, and what the worker lost by not delivering.
    expect(await money()).toBe(5_300_000n);
    expect(lines.filter(line => line.includes("bot's wallet also got 0.30 USDC, the deposit of the worker who did not deliver."))).toEqual([expect.stringContaining("\nBack: 2.00 USDC\nDeposit of the worker: 0.30 USDC\n")]);
  });

  it.each(["nobody took it", "nobody disputed the turn-down"])("says that the money is not there when the bot has no SOL for the last step, and then that it is: %s", async how => {
    await open();
    const { order } = how === "nobody took it" ? await placed(bot, NAMES) : await delivered("No.");
    if (how !== "nobody took it") await bot.yes((await bot.tool("market_buy", { action: "turn_down", order, reason: "This is one word and no list of names." })).data.ask as string);
    await other.kill();
    // Everything was sent out meanwhile, but for what keeps the account open: 9,120 more pay for the last step.
    await world.market.setBalance(home.config.bot, 890_880n);
    const { lines, ask } = listener(bot), list = () => ask("market_buy", { action: "list" });
    await world.sleep(73 * HOUR);
    await list();
    for (let i = 0; i < 3; i++) { await world.sleep(6 * 60_000); await list(); }
    expect(await money()).toBe(3_000_000n);
    await world.market.fund(home.config.bot, 0.01);
    await world.sleep(6 * 60_000);
    await eventually(() => deskOf(bot.ctx).order(order).receipt === "done", "the end", 90_000);
    for (let i = 0; i < 2; i++) await list();
    expect(await money()).toBe(5_000_000n);
    const heard = lines.map(line => line.replace(/^1 order is open\. /, "")), first = (said: RegExp) => heard.findIndex(line => said.test(line));
    const [soon, not, back] = [first(/ come back by themselves\./), first(/ are not back yet\. The marketplace still holds them\. |The money cannot come back yet\./), first(/^Money back: 2\.00 USDC for "Ten names for a cat" is in the bot's wallet again\./)];
    expect([soon >= 0, not > soon, back > not]).toEqual([true, true, true]);
    expect(heard.filter(line => /^Money back/.test(line))).toHaveLength(1);
  });

  it("gets the money back when nobody takes the job in time", async () => {
    await open();
    const { order } = await placed(bot, NAMES);
    expect((await endOf(order, 25 * HOUR, "later")).ends).toEqual([expect.stringMatching(/^Money back: 2\.00 USDC for "Ten names for a cat" is in the bot's wallet again\. .*Nobody took this request in time, /)]);
    expect(await money()).toBe(5_000_000n);
  });
});
