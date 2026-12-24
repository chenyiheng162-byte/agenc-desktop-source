/** A buyer and a worker in two separate homes sharing only the local test marketplace. */
import { afterEach, expect, it } from "vitest";
import { MODULES } from "../registry.js";
import { startBot, stopBots } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { said, shown, until, waiting } from "./testing.js";
import { firstLine } from "../testing/words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); }, 30_000);

it.skipIf(worldMissing)("keeps a named job and worker together through payment and announces it once per side", async () => {
  world = await startWorld();
  const buyerHome = await world.enrolledHome({ sol: 1, usdc: 5 }, { name: "buyer" });
  const workerHome = await world.enrolledHome({ sol: 1, usdc: 5 }, { name: "worker" });
  const buyer = await startBot(world, buyerHome, MODULES);
  const agent = await startBot(world, workerHome, MODULES);
  const worker = workerHome.config.bot;
  await agent.mayWork({
    until: world.now() + 86_400_000, networkLamports: "20000000",
    work: { kinds: ["text"], jobs: 1, perJobCents: 30, totalCents: 30, minPayCents: 95 }, buy: null,
  });
  const status = await agent.tool("market_status");
  expect(status.ok && status.text).toContain("1 more job, up to 0.30 USDC at risk");

  const title = "Three local subjects";
  const post = await buyer.tool("market_buy", {
    action: "post", title, request: "List three fictional email subjects in English, one per line.",
    reward_usdc: "1.00", deliver_hours: 24, review_hours: 24,
  });
  expect(post).toMatchObject({ ok: true, data: { state: "asked" } });
  const quote = await shown(buyer, post.data.ask);
  expect(quote.line("Network")).toContain("for fees and for the job's record, not returned");
  expect(await buyer.yes(post.data.ask)).toMatchObject({ ask: { state: "done" } });
  const order = post.data.order;
  const seen = await until(buyer, order, "placed");
  const task = seen.data.task;
  expect(task).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const link = "https://agenc.ag/tasks/" + task;
  const match = async (claimed: boolean) => {
    const item = { order, task, link, ...(claimed ? { worker } : {}) };
    expect((await buyer.tool("market_status")).data.orders).toEqual([expect.objectContaining(item)]);
    expect((await buyer.tool("market_buy", { action: "read", order })).data).toMatchObject(item);
  };
  await match(false);
  const chosen = await agent.tool("market_work", { action: "take", task: "Take this job: " + link });
  expect(chosen).toMatchObject({ ok: true, data: { state: "yours", title } });
  await until(buyer, order, "taken");
  await match(true);
  const used = await agent.tool("market_status");
  expect(used.ok && used.text).toContain("The limits ended (used up). Nothing new is started.");
  expect(await world.market.usdc(worker)).toBe(4_700_000n);

  const text = "Holiday coverage\nNew studio address\nCommunity picnic";
  const sent = await agent.tool("market_work", { action: "deliver", job: chosen.data.job, text });
  expect(sent).toMatchObject({ ok: true, data: { state: "sent" } });
  await until(buyer, order, "delivered");
  await match(true);
  const pay = await waiting(buyer, "pay");
  const payment = await shown(buyer, pay);
  expect(payment.text).toBe(text);
  expect(payment.line("Worker")).toBe(worker);
  expect(payment.line("Of that")).toBe("0.95 USDC to the worker, 0.05 USDC to the marketplace");
  expect(await world.market.usdc(worker)).toBe(5_000_000n);
  expect(await buyer.yes(pay)).toMatchObject({ ask: { state: "done" } });
  const paid = await until(buyer, order, "paid");
  expect(paid.data).toMatchObject({ order, task, link, worker });
  expect((await buyer.tool("market_status")).data.orders).toHaveLength(0);

  await eventually(() => agent.ctx.events.last("paid").length === 1, "worker receipt", 30_000);
  await eventually(() => buyer.ctx.events.last("spent").length === 1, "buyer receipt", 30_000);
  const notices = () => {
    expect(said(buyer).filter(t => t.startsWith("Payment sent"))).toHaveLength(1);
    expect(said(agent).filter(t => t.startsWith("Payment received")).map(firstLine)).toEqual([
      'Payment received: 0.95 USDC for "Three local subjects". It is final.',
    ]);
  };
  notices();
  await buyer.tool("market_status");
  await agent.tool("market_status");
  notices();
  for (const step of ["CreateTaskHumanless", "ClaimTaskWithJobSpec", "SubmitTaskResult", "AcceptTaskResult"]) {
    expect(await world.market.count(step), step).toBe(1);
  }
  expect(await world.market.usdc(worker)).toBe(5_950_000n);
  expect(await world.market.usdc(buyerHome.config.bot)).toBe(4_000_000n);
}, 120_000);
