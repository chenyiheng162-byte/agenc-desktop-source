/** A delivery that changes while somebody reads it: the question about its price is never for another one than the one that is shown with it. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { hand, handAgain, take, worker } from "./testing.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("a look at a delivery", { timeout: 180_000 }, () => {
  it.each([["its text", "wallet", "jobs.delivery"], ["what paying it costs", "reader", "jobs.reviewRecord"]] as const)("shows the one that is there now when %s was read before another chat sent it back", async (_what, client, method) => {
    world = await startWorld();
    const other = await world.party("worker", { sol: 1, usdc: 5 }).then(worker), { bot, talk, yes } = await newBot(world, { sol: 1, usdc: 5 }), second = chatWith(world, bot, "chat-2");
    const posted = await talk("market_buy", { action: "post", title: "A line", request: "Send one line of text about a cat, please.", reward_usdc: "2.00" }), { order } = posted.data;
    await yes(posted.data.ask);
    const task = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId, limit: 20 })).jobs.find(job => job.task && job.status === "waiting")?.task, "the order");
    await take(other, task);
    await hand(other, task, "The first line.");
    const read = { action: "read", order }, waits = () => bot.ctx.asks.list("open").find(ask => ask.kind === "pay")?.id;
    await eventually(waits, "the delivery", 60_000);

    // One answer of the wallet service is on its way to this chat while the other one does all this.
    const from = bot.ctx[client], call = from.call.bind(from) as (...all: unknown[]) => Promise<unknown>;
    let there!: () => void, go!: () => void;
    const [held, until] = [new Promise<void>(resolve => { there = resolve; }), new Promise<void>(resolve => { go = resolve; })];
    from.call = (async (...all: unknown[]) => { const value = await call(...all); if (all[0] === method) { from.call = call as never; there(); await until; } return value; }) as never;
    const reading = talk("market_buy", read);
    await held;
    const { data: { ask } } = await second.talk("market_buy", { action: "changes", order, reason: "Please write it about a dog." });
    expect(await second.yes(ask)).toMatchObject({ data: { state: "done" } });
    // Whether the worker looks in the right moment is no matter here.
    const again = () => handAgain(world, other, task, "The second line.");
    await again().catch(again);
    await eventually(waits, "the second delivery", 60_000);
    go();

    const said = await reading;
    expect(said).toMatchObject({ ok: true, data: { state: "asked", ask: waits(), delivery: { text: "The second line." } } });
    expect(JSON.stringify(said)).not.toContain("The first line.");
    expect(await yes(said.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect(wordsOf(await second.talk("market_buy", read))).toMatch(/^"A line" is paid with 2\.00 USDC\./);
  });
});
