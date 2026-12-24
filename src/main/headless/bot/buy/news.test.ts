/**
 * What somebody else did to an order, or the time, comes to the person by itself: as soon as it happens while the bot is still in its
 * turn, and with the first answer after a sleep, whatever they asked. Each once.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf, type Answer } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type Party, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { hand, handAgain, take, worker, workersJob } from "./testing.js";

vi.setConfig({ testTimeout: 300_000 });
const HOUR = 3_600_000, REQUEST = "Send ten names, one per line.";
let world: World;
afterEach(async () => { await stopBots({ open: true }); await world?.close(); decideInChat(false); }, 60_000);

const release = async ({ owner, agentId }: Party, task: string) => {
  const quote = await owner.call("work.quote", { agentId, task, action: "release", scopedWork: true });
  await owner.call("work.decide", { id: quote.id, approve: true });
};

/** A buyer in the chat. `hears`: every answer as a chat gets it, what others did in front, and a chat gets that once. */
async function buyer(options: Parameters<typeof startWorld>[0] = {}) {
  world = await startWorld(options);
  const { bot, home, talk, yes } = await newBot(world, { sol: 1, usdc: 30 });
  const heard: string[] = [];
  const hears = async (said: Promise<Answer>) => {
    const answer = await said, notices = answer.notices ?? [];
    await bot.ask("notice.shown", { ids: notices.map(({ id }) => id) });
    const words = [...notices.map(({ text }) => text), wordsOf(answer)].join("\n");
    heard.push(words);
    return words;
  };
  const order = async (title: string, more: object = {}): Promise<{ order: string; task: string }> => {
    const { data } = await talk("market_buy", { action: "post", title, request: REQUEST, reward_usdc: "2.00", deliver_hours: 24, review_hours: 24, ...more });
    await yes(data.ask);
    const task = await eventually(async () => (await talk("market_buy", { action: "read", order: data.order })).data?.task as string | undefined, "the order on the marketplace");
    return { order: data.order, task };
  };
  const read = (name: string, done: (answer: Answer) => unknown) => eventually(async () => { const answer = await talk("market_buy", { action: "read", order: name }); return done(answer) && answer; }, "the order", 60_000);
  const night = async (ms: number) => { await world.sleep(ms); await bot.background.woke(ms); };
  return { bot, home, talk, yes, hears, heard, order, read, night };
}
const seller = async (name: string) => worker(await world.party(name, { sol: 1, usdc: 5 }));
/** Everything a chat heard about one order that is over, in all answers together. */
const about = (heard: string[], title: string) => heard.join("\n").split("\n").filter(line => line.includes(`"${title}"`) && !line.startsWith("Orders:"));

// 60_000: the wallet service looks by itself once a minute, as it does for people.
const SLOW = { pollMs: 60_000, tickMs: 60_000, stepMs: 15_000 };
describe.skipIf(worldMissing)("while the computer slept", () => {
  it("others delivered, gave back and disputed: the first answer begins with all of it, and the next one has nothing of it", async () => {
    const { bot, talk, yes, hears, order, read, night } = await buyer(SLOW), [one, two] = await Promise.all([seller("one"), seller("two")]);
    const refused = await order("Ten names for a dog");
    await take(one, refused.task);
    await hand(one, refused.task, "Rex");
    await read(refused.order, answer => answer.data?.delivery);
    await yes((await talk("market_buy", { action: "turn_down", order: refused.order, reason: "This is one name and no list of ten." })).data.ask);
    await eventually(async () => (await workersJob(one, refused.task)).canDispute, "the worker to be able to dispute", 90_000);
    const [taken, open] = [await order("Ten names for a cat"), await order("Ten names for a bird")];
    await take(two, taken.task);
    await read(taken.order, answer => answer.data?.state === "taken");
    await hears(talk("market_status"));

    await hand(two, taken.task, "Smoke\nAsh");
    // Taken and given back between two looks.
    await take(two, open.task);
    await release(two, open.task);
    await one.decide((await workersJob(one, refused.task)).id, "dispute", "The job asked for names and this is one.");
    await night(8 * HOUR);
    const first = await hears(talk("market_wallet", { action: "show" }));
    expect(first).toContain(`"Ten names for a cat" was delivered. Read it before you answer, and tell the person what came: market_buy with action read and order ${taken.order}. Without a decision 2.00 USDC is paid by itself on `);
    expect(first).toContain("Whoever took \"Ten names for a bird\" gave it back. It is open for everybody again, and your 2.00 USDC are still held.");
    expect(first).toContain("The worker disputes that \"Ten names for a dog\" was turned down.");
    expect(first).toMatch(/\nIt has [\d.]+ USDC and [\d.]+ SOL\. /);
    expect((await talk("market_wallet", { action: "show" })).notices ?? []).toEqual([]);
    expect(bot.ctx.notices.unsaid()).toBe(0);
  });

  it("the time of three orders was over: each is told once, whichever answer comes first and whoever is faster, the wallet or the chat", async () => {
    const { bot, talk, hears, heard, order, read, night } = await buyer(), [one, two] = await Promise.all([seller("one"), seller("two")]);
    const [nobody, late, undecided] = [await order("Ten names for a dog"), await order("Ten names for a cat"), await order("Ten names for a bird")];
    await take(one, late.task);
    await read(late.order, answer => answer.data?.state === "taken");
    await one.kill();
    await take(two, undecided.task);
    await hand(two, undecided.task, "Pip");
    await read(undecided.order, answer => answer.data?.delivery);
    await hears(talk("market_status"));
    heard.length = 0;
    await night(25 * HOUR);
    // A search for something else is answered in the connector, and gets its news with this.
    const { notices } = await bot.ask("news");
    await bot.ask("notice.shown", { ids: notices.map(({ id }) => id) });
    heard.push(...notices.map(({ text }) => text));
    await eventually(() => ["refunded", "refunded", "paid"].every((state, at) => bot.ctx.events.last("order", 50).some(event => event.order === [nobody, late, undecided][at]!.order && event.state === state)), "the end of all three", 90_000);
    await eventually(() => bot.ctx.events.last("spent").length, "the payment", 90_000);
    for (let i = 0; i < 2; i++) await hears(talk("market_wallet", { action: "show" }));
    // The money once, with its receipt. And the reason once: when the time was over, or together with the money.
    for (const [title, reason, money] of [
      ["Ten names for a dog", /^Nobody took "Ten names for a dog" in time\. Your 2\.00 USDC come back by themselves\.$| Nobody took this request in time, /, /^Money back: 2\.00 USDC for "Ten names for a dog" is in the bot's wallet again\./],
      ["Ten names for a cat", /^"Ten names for a cat" was not delivered in time\. Your 2\.00 USDC come back by themselves\.$| did not deliver in time, /, /^Money back: 2\.00 USDC for "Ten names for a cat" is in the bot's wallet again\./],
      ["Ten names for a bird", /^The time to decide about "Ten names for a bird" is over, so 2\.00 USDC are paid by themselves\.$|Nobody decided about the delivery in time\.$/, /^Payment sent: 2\.00 USDC for "Ten names for a bird"\. It is final\./],
    ] as const) expect([reason, money, new RegExp(`^Receipt for "${title}"$`)].map(what => about(heard, title).filter(line => what.test(line)).length), title).toEqual([1, 1, 1]);
    expect(heard.join("\n").match(/bot's wallet also got 0\.30 USDC, the deposit of the worker who did not deliver\./g)).toHaveLength(1);
  });
});

describe.skipIf(worldMissing)("while the bot is still in its turn", () => {
  it("it waits for the delivery and for the new version after changes, and each comes with its one question", async () => {
    const { bot, talk, yes, order } = await buyer(), one = await seller("one"), { order: name, task } = await order("Ten names for a cat");
    const waits = () => talk("market_buy", { action: "wait", order: name });
    let said = waits();
    await take(one, task);
    await hand(one, task, "Smoke\nAsh");
    const came = await said;
    expect(wordsOf(came)).toMatch(/^"Ten names for a cat" was delivered\. Without a decision .+\nPay for "Ten names for a cat"\?\n/);
    expect(came).toMatchObject({ data: { state: "asked", delivery: { text: "Smoke\nAsh" } } });
    // The answer says it, so no notice says it beside it or later.
    expect([came.notices ?? [], bot.ctx.notices.unsaid()]).toEqual([[], 0]);
    const wish = await talk("market_buy", { action: "changes", order: name, reason: "There are only two names. Please send ten." });
    expect(wordsOf(await yes(wish.data.ask))).toContain(` call market_buy with action wait and order ${name} now.`);
    said = waits();
    await handAgain(world, one, task, "Smoke\nAsh\nFog");
    const again = await said, second = again.data?.delivery ? again : await waits();
    expect(wordsOf(second)).toMatch(/^The new version of "Ten names for a cat" was delivered\. /);
    expect(second.data.delivery.text).toBe("Smoke\nAsh\nFog");
  });

  it("the seller of a service gives the order back: one question, and one yes brings the money home", async () => {
    const { bot, home, talk, yes, hears } = await buyer();
    // This seller takes every order and gives it back at once.
    const party = await world.party("seller", { sol: 2, usdc: 5 }, { executor: [process.execPath, "-e", "process.exit(78)", "{prompt}"] });
    const service = await party.offer({ name: "Boat names", summary: "Three names for your boat.", usdc: "10.00" });
    await eventually(async () => (await bot.ctx.wallet.call("market.find", { query: "Boat names" })).services.length, "the service on offer", 60_000);
    const { data } = await talk("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_usdc: "10.00" }), has = () => world.market.usdc(home.config.bot);
    expect(await hears(yes(data.ask))).toMatch(/^"Boat names" is ordered for 10\.00 USDC\. Tell the person so in one short sentence\. Then wait some minutes for it: call market_buy with action wait and order /);
    expect(await has()).toBe(20_000_000n);
    let words = "";
    for (let i = 0; i < 4 && !/gave/.test(words); i++) words = await hears(talk("market_buy", { action: "wait", order: data.order }));
    expect(words).toBe(`The seller gave "Boat names" back. Your 10.00 USDC are still held. Ask the person: Shall I get them back? After a yes call market_buy with action cancel and order ${data.order} at once, without another question.`);
    expect(await hears(talk("market_buy", { action: "cancel", order: data.order }))).toMatch(/^"Boat names" was cancelled\. Money back: 10\.00 USDC for "Boat names" is in the bot's wallet again\./);
    expect(await has()).toBe(30_000_000n);
    expect([await world.market.count("CancelTask", "bot"), bot.ctx.notices.unsaid()]).toEqual([1, 0]);
  });
});
