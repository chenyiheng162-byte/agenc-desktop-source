/** Money that could not be paid into the bot's wallet: it is told once, stands in the status and with the wallet, and comes in with one yes. */
import { afterEach, describe, expect, it } from "vitest";
import { said } from "../buy/testing.js";
import { startBot, stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { MODULES } from "../registry.js";

describe.skipIf(worldMissing)("money that the wallet's USDC account did not take", { timeout: 240_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  const TITLE = "Write one sentence about trains", WAITS = `0.95 USDC for "${TITLE}" waits for the bot's wallet at the marketplace, because the wallet's USDC account did not take it. It is not lost.`;
  /** A job that was done and paid, and the pay did not come in. */
  async function owed() {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 1, usdc: 50 }), chat = await newBot(world, { sol: 0.3, usdc: 0.3 }), { ctx } = chat.bot;
    const { id, task } = await buyer.post({ request: `${TITLE}.`, usdc: "1.00" }), { data } = await chat.talk("market_work", { action: "take", task: task! });
    await chat.talk("market_work", { action: "deliver", job: data.job, text: "The train left." });
    await world.market.loseUsdc(ctx.bot);
    await buyer.approve(id);
    const look = () => chat.talk("market_status");
    const status = await eventually(async () => { const now = await look(); return now.data.asks.some((ask: { kind: string }) => ask.kind === "collect") && now; }, "the question about the pay", 60_000);
    return { ...chat, ctx, job: data.job as string, status, look, ask: status.data.asks.find((ask: { kind: string }) => ask.kind === "collect").id as string };
  }

  it("is told once, stands in the status and with the wallet, and one yes brings it in", async () => {
    const { bot, ctx, talk, yes, look, status, ask, job } = await owed();
    expect(wordsOf(status)).toContain(`1 request waits for a yes: Bring in 0.95 USDC (${ask}).`);
    expect(wordsOf(await talk("market_wallet", { action: "show" }))).toContain(` ${WAITS} Whether it comes in waits for their yes: market_answer, ask ${ask}, answer show.`);
    // The job itself is over. Nobody waits for its buyer any more.
    await eventually(async () => (await look()).data.jobs.length === 0, "the end of the job", 90_000);
    expect(wordsOf(await talk("market_work", { action: "read", job }))).toContain("The buyer paid. The pay could not come into the bot's wallet and waits at the marketplace.");
    const asked = await talk("market_answer", { ask, answer: "show" });
    expect(asked.data.figures).toMatchObject({ what: `Bring 0.95 USDC for "${TITLE}" into the bot's wallet`, "Comes in": "0.95 USDC", Network: "0.000005 SOL, and 0.00203928 SOL to open the wallet's USDC account", together: "0.00204428 SOL" });
    const before = await world.market.balance(ctx.bot);
    expect(await yes(ask)).toMatchObject({ ok: true, data: { state: "done" }, text: "0.95 USDC came into the bot's wallet." });
    expect(await world.market.usdc(ctx.bot)).toBe(950_000n);
    // The bot's wallet paid for it. The other one never has anything here.
    expect(before - await world.market.balance(ctx.bot)).toBeLessThanOrEqual(2_044_280n);
    await world.sleep(60_000);
    await look();
    // Every news ever made here. The one of the pay is the answer to the yes.
    expect(said(bot)).toEqual([`${WAITS} One yes brings it in.`]);
    expect((await look()).data.asks).toEqual([]);
    // The records have it a little later. Until then nobody asks once more.
    await eventually(async () => (await ctx.reader.call("overview", { localOnly: true })).agents[0]!.usdcOwed === undefined, "the records to know that it came", 60_000);
    expect(await world.market.count("WithdrawTokenCredit", "bot")).toBe(1);
  });

  it("stays where it is after a no, and is asked about again only with the wallet", async () => {
    const { talk, no, look, ask } = await owed();
    expect(await no(ask)).toMatchObject({ ok: true, text: "Nothing was sent. The money waits at the marketplace as long as it takes." });
    await world.sleep(60_000);
    expect((await look()).data.asks).toEqual([]);
    const shown = await talk("market_wallet", { action: "show" });
    expect(wordsOf(shown)).toContain(WAITS);
    expect((await look()).data.asks).toHaveLength(1);
  });

  it("is looked up when its answer got lost, and comes in once", async () => {
    const { ctx, talk, yes, ask } = await owed();
    await talk("market_answer", { ask, answer: "show" });
    await world.market.cutOnSend();
    const sent = await yes(ask);
    expect(sent.data.state, wordsOf(sent)).toBe("unknown");
    await world.market.cut(false);
    await eventually(() => ctx.asks.get(ask)?.state === "done", "the end of it", 60_000);
    expect(ctx.asks.get(ask)!.outcome).toBe("0.95 USDC came into the bot's wallet.");
    expect(await world.market.count("WithdrawTokenCredit", "bot")).toBe(1);
  });

  it("says what is missing where the wallet cannot pay the network", async () => {
    const { ctx, talk, ask } = await owed();
    await world.market.setBalance(ctx.bot, 1_000_000n);
    expect(await talk("market_answer", { ask, answer: "show" })).toMatchObject({ ok: false, error: "low_money", message: expect.stringMatching(/^The bot's wallet has too little SOL to bring this in\. 0\.005 SOL is enough\. The person sends it on Solana to /) });
    await world.market.setBalance(ctx.bot, 5_890_880n);
    expect(await talk("market_answer", { ask, answer: "show" })).toMatchObject({ ok: true, data: { state: "asked" } });
  });

  it("is the same for the money of an order that came back, and on the AgenC screen", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1, usdc: 5 }), bot = await startBot(world, home, MODULES);
    const { data } = await bot.tool("market_buy", { action: "post", title: "Haiku about snow", request: "Write a haiku about snow.", reward_usdc: "2.00" });
    await bot.yes(data.ask);
    await eventually(async () => (await bot.tool("market_buy", { action: "read", order: data.order })).data.state === "placed", "the order");
    await world.market.loseUsdc(home.config.bot);
    expect(await bot.tool("market_buy", { action: "cancel", order: data.order })).toMatchObject({ ok: true, data: { state: "cancelled" } });
    const { id } = await eventually(async () => (await bot.ask("asks.list")).asks.find(ask => ask.kind === "collect" && ask.state === "open"), "the question about it", 60_000);
    expect(await bot.yes(id)).toMatchObject({ ask: { state: "done", outcome: "2.00 USDC came into the bot's wallet." } });
    expect(await world.market.usdc(home.config.bot)).toBe(2_000_000n);
  });
});
