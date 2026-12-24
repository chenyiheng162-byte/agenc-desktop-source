/**
 * The network goes away, or the computer sleeps, at the very moment of a payment. After it both sides read twice: the
 * money moved once, to the right wallet, in the right amount, the network has it for good, and it is told once.
 */
import { afterEach, describe, expect, it } from "vitest";
import { forgetDesks } from "../buy/module.js";
import { hand, placed, said, take, waiting, worker } from "../buy/testing.js";
import { MODULES } from "../registry.js";
import { eventually, worldMissing, type Party } from "../testing/world.js";
import { scene, type Scene } from "../work/testing/scene.js";
import { firstLine } from "../testing/words.js";

let at: Scene | undefined;
afterEach(async () => { await at?.close(); forgetDesks(); at = undefined; }, 40_000);

const HOUR = 3_600_000, NAME = "Ten names for a cat";
type Told = { way: string; amount: string; signature?: string; task?: string };
/** The settlement the network has, and nothing beside it. */
async function settlement(who: string): Promise<string> {
  const rows = (await at!.world.market.landed()).filter(row => row.steps.includes("AcceptTaskResult"));
  expect(rows.map(row => row.who)).toEqual([who]);
  const [final] = await at!.world.market.finality([rows[0]!.signature]);
  expect(final).toMatchObject({ signature: rows[0]!.signature });
  expect(rows[0]!.final).toBe(true);
  return rows[0]!.signature;
}
/** Read until the payment is told, then once more. */
async function readTwice(way: "received" | "sent"): Promise<Told[]> {
  const read = async () => ((await at!.bot.tool("market_status")).data?.paid ?? []) as Told[];
  await eventually(async () => (await read()).some(row => row.way === way), "the payment in the status", 90_000);
  const first = await read(), second = await read();
  expect(second).toEqual(first);
  return second;
}

describe.skipIf(worldMissing)("a payment in whose moment the network goes away or the computer sleeps", { timeout: 240_000 }, () => {
  it.each(["no network", "asleep for three hours", "the wallet service is killed", "no network and then asleep"])("reaches the bot that worked for it once (%s)", async how => {
    const { world, buyer, home, bot, work, sleep } = at = await scene({ modules: MODULES });
    const before = await world.market.usdc(home.config.bot);
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00", days: 2 });
    const got = await eventually(async () => { const answer = await work("next", { wait_seconds: 10 }); return answer.data?.state === "yours" && answer; }, "the job in hand", 60_000);
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    expect(await world.market.usdc(home.config.bot)).toBe(before);
    await eventually(async () => (await buyer.job(job.id)).status === "delivered", "the delivery at the buyer");

    if (how.includes("no network")) await world.market.cut(true, "bot");
    if (how.includes("killed")) await world.killWallet(home.paths);
    expect((await buyer.approve(job.id)).status).toBe("paid");
    if (how.includes("asleep")) await sleep(3 * HOUR);
    await world.market.cut(false, "bot");

    const told = await readTwice("received");
    const signature = await settlement("buyer");
    expect(told).toEqual([expect.objectContaining({ way: "received", amount: "0.95 USDC", signature, task: job.task })]);
    expect(await world.market.usdc(home.config.bot)).toBe(before + 950_000n);
    expect(bot.ctx.events.last("paid", 10)).toMatchObject([{ signature, job: got.data.job, task: job.task, amount: { asset: "USDC", units: "950000" } }]);
    expect(said(bot).filter(text => text.startsWith("Payment received")).map(firstLine)).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
  });

  /** The bot is the buyer. Somebody took its job and handed it in, and the owner is asked to pay. */
  async function delivered(): Promise<{ other: Party; order: string; task: string; pay: string; before: { bot: bigint; other: bigint } }> {
    at = await scene({ modules: MODULES, money: { sol: 1, usdc: 8 } });
    const other = await worker(await at.world.party("worker", { sol: 1, usdc: 5 }));
    const { order, task } = await placed(at.bot, { action: "post", title: NAME, request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 48 });
    const theirs = await at.world.market.usdc(other.address);
    await take(other, task);
    await hand(other, task, "Smoke\nAsh");
    await eventually(async () => (await at!.bot.tool("market_buy", { action: "read", order })).data?.state === "delivered", "the delivery", 60_000);
    return { other, order, task, pay: await waiting(at.bot, "pay"), before: { bot: await at.world.market.usdc(at.home.config.bot), other: theirs } };
  }

  it.each(["no network from the yes on", "the answer is lost and the network is gone", "asleep between the figures and the yes", "asleep right after the yes", "the wallet service is killed in the yes"])("goes out once with the owner's yes (%s)", async how => {
    const { other, order, task, pay, before } = await delivered();
    const { world, bot, home, sleep } = at!;
    const quote = async () => (await bot.ask("asks.quote", { id: pay })).quote!;
    const yes = (quoteId: string) => bot.ask("asks.approve", { id: pay, quoteId, secret: home.secret }).then(answer => answer, (error: Error) => error);
    let { quoteId } = await quote();
    if (how.startsWith("no network")) {
      await world.market.cut(true, "bot");
      await yes(quoteId);
      expect(await world.market.count("AcceptTaskResult")).toBe(0);
      await world.market.cut(false, "bot");
    } else if (how.startsWith("the answer is lost")) {
      await world.market.loseAnswers(1);
      const sending = yes(quoteId);
      await eventually(async () => await world.market.count("AcceptTaskResult", "bot") === 1, "the payment on the network", 60_000);
      await world.market.cut(true, "bot");
      await new Promise(resolve => setTimeout(resolve, 5_000));
      await world.market.cut(false, "bot");
      await sending;
    } else if (how.startsWith("asleep between")) {
      await sleep(3 * HOUR);
      // Figures from before the sleep are shown anew first, and nothing goes out for the old ones.
      const late = await yes(quoteId);
      if (!(late instanceof Error) && late.changed) expect(await world.market.count("AcceptTaskResult")).toBe(0);
    } else if (how.startsWith("asleep right after")) {
      const sending = yes(quoteId);
      await sleep(3 * HOUR);
      await sending;
    } else {
      const sending = yes(quoteId);
      await world.killWallet(home.paths);
      await sending;
    }
    // Whoever sees the question still open says yes once more. That is what people do.
    await eventually(async () => (await bot.ask("status")).ready, "the wallet service", 60_000);
    await eventually(async () => {
      if ((await bot.tool("market_buy", { action: "read", order })).data?.state === "paid") return true;
      const open = (await bot.ask("asks.list")).asks.find(ask => ask.id === pay && ask.state === "open");
      if (open) { ({ quoteId } = await quote().catch(() => ({ quoteId }))); await yes(quoteId); }
      return false;
    }, "the order to be paid", 120_000);
    // And once more after that. A second yes must not pay again.
    await yes(quoteId);

    const told = await readTwice("sent");
    const signature = await settlement("bot");
    expect(told).toEqual([expect.objectContaining({ way: "sent", amount: "2.00 USDC", signature, task })]);
    // With the answer to the yes, or once it is final where that answer was lost. One of the two.
    expect(said(bot).filter(text => text.startsWith("Payment sent")).map(text => firstLine(text).replace(/ It is final\.$/, ""))).toEqual([`Payment sent: 2.00 USDC for "${NAME}".`]);
    // The reward was held since the order. The worker has it less the fee, and the deposit back.
    expect(await world.market.usdc(home.config.bot)).toBe(before.bot);
    expect(await world.market.usdc(other.address)).toBe(before.other + 1_900_000n);
  });
});
