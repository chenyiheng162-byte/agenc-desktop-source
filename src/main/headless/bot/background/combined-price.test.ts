import { expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing } from "../testing/world.js";
import { hand, handAgain, take, worker } from "../buy/testing.js";
import { decideInChat } from "../words.js";

it.skipIf(worldMissing)("shows the new public submission with its price and applies only its one answer once", async () => {
  const world = await startWorld();
  try {
    const seller = await worker(await world.party("worker", { sol: 1, usdc: 5 }));
    const buyer = await newBot(world, { sol: 1, usdc: 5 });
    const feeCount = () => world.market.count("AcceptTaskResult", "bot");
    const post = await buyer.talk("market_buy", { action: "post", title: "Shorten a sentence", request: "Send one sentence about keeping a job brief clear.", reward_usdc: "1.00", deliver_hours: 24, review_hours: 24 });
    expect(post, wordsOf(post)).toMatchObject({ ok: true, data: { state: "asked" } });
    const order = post.data.order as string;
    expect(await buyer.yes(post.data.ask as string)).toMatchObject({ ok: true, data: { state: "done" } });
    const task = await eventually(async () => (await buyer.bot.ctx.wallet.call("jobs.list", { agentId: buyer.bot.ctx.agentId, limit: 10 })).jobs.find(row => row.status === "waiting")?.task, "public job");
    await take(seller, task);
    const call = (action: string, extra: object = {}) => buyer.talk("market_buy", { action, order, ...extra });
    const read = (text: string) => eventually(async () => {
      const row = await call("read");
      if (row.data?.state !== "asked" || !JSON.stringify(row.data.delivery).includes(text)) return false;
      expect(wordsOf(row)).toContain("1.00 USDC");
      return row.data.ask as string;
    }, "new priced revision", 70_000);
    const first = "Write a clear brief for the job.", second = "Define the deliverable in one sentence.";
    await hand(seller, task, first);
    const previous = await read(first);
    const change = await call("changes", { reason: "Please give one specific suggestion." });
    expect(change, wordsOf(change)).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(await buyer.yes(change.data.ask as string)).toMatchObject({ ok: true, data: { state: "done" } });
    await handAgain(world, seller, task, second);
    const current = await read(second);
    expect(current).not.toEqual(previous);
    await buyer.yes(previous);
    expect(await feeCount()).toBe(0);
    expect(await world.market.usdc(seller.address)).toBe(5_000_000n);
    const answer = await buyer.yes(current);
    expect(answer, wordsOf(answer)).toMatchObject({ ok: true, data: { state: "done" } });
    await buyer.yes(current);
    expect(await feeCount()).toBe(1);
    expect(await world.market.usdc(seller.address)).toBe(5_950_000n);
    expect(await world.market.usdc(buyer.home.config.bot)).toBe(4_000_000n);
    expect((await call("read")).data).toMatchObject({ state: "paid", delivery: { text: expect.stringContaining(second) } });
  } finally { await stopBots(); await world.close(); decideInChat(false); }
}, 240_000);
