/** The network or the computer goes away in the middle of a step: money moves once or not at all, and the person hears how it ended. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Ask } from "../contract.js";
import { killProcesses, openChat, runBot, stopBots, type RunningBot } from "../testing/bot.js";
import { conversation, newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { SOON_MS } from "./chat.js";

let world: World;
afterEach(async () => { await stopBots(); killProcesses(); await world?.close(); decideInChat(false); }, 40_000);

const over = (bot: RunningBot, ask: string) => eventually(() => { const now = bot.ctx.asks.get(ask)!; return !["unknown", "approved"].includes(now.state) && now; }, "the end of the step", 90_000);

describe.skipIf(worldMissing)("a step whose answer is lost", { timeout: 240_000 }, () => {
  it("money out goes out once or not at all, and the status names it until its end is known", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { bot, talk, yes } = await newBot(world, { sol: 0.2, usdc: 5 });
    const send = async () => (await talk("market_wallet", { action: "send", to, amount: "1", asset: "USDC" }));
    // Only the answer is lost: it is looked up at once.
    const first = await send();
    await world.market.loseAnswers(1);
    expect(await yes(first.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    // The network goes right after the send.
    const second = await send();
    await world.market.cutOnSend();
    const said = await yes(second.data.ask), known = said.data.state === "done";
    // On a busy computer its end can be known before the network is gone. Then the answer has it, and nothing waits.
    if (known) expect(wordsOf(said)).toMatch(/1\.00 USDC went out to /);
    else {
      expect(wordsOf(said)).toMatch(/Do not repeat it\. market_status says how it ended\.$/);
      const status = await talk("market_status");
      expect(wordsOf(status)).toMatch(/^(?:The marketplace cannot be reached right now\. .+\n)?On its way after a yes: Send 1\.00 USDC out\. The network has not said yet how it ended\./);
      expect(wordsOf(status)).not.toContain("Nothing new.");
      expect(status.data.pending).toEqual([{ id: second.data.ask, kind: "send", title: "Send 1.00 USDC out" }]);
      expect(await send()).toMatchObject({ ok: false, error: "busy" });
    }
    await world.market.cut(false);
    expect(await over(bot, second.data.ask)).toMatchObject({ state: "done" });
    const after = await talk("market_status");
    if (!known) expect(after.notices).toMatchObject([{ kind: "spent", text: expect.stringMatching(/^Receipt for "Money out to .+"\nSent: 1\.00 USDC\n/) }, { kind: "answered", text: expect.stringMatching(/^You said yes: "Send 1\.00 USDC out"\. 1\.00 USDC went out to /) }]);
    expect(after.data.pending).toBeUndefined();
    expect(wordsOf(after).match(/Payment sent: 1\.00 USDC for "money out to /g)).toHaveLength(2);
    // It never reaches the network.
    const third = await send();
    await world.market.dropSends(1);
    expect(await yes(third.data.ask)).toMatchObject({ ok: true, data: { state: "unknown" } });
    await world.sleep(120_000);
    expect(await over(bot, third.data.ask)).toMatchObject({ state: "failed", outcome: "The network did not take it. The money is where it was." });
    expect(await world.market.usdc(to)).toBe(2_000_000n);
    expect(await world.market.count("token", "bot")).toBe(2);
  });

  it("an order is placed once and paid once, and a delivery that is being paid is not called undecided", async () => {
    world = await startWorld();
    const service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix: "Three lines." });
    const { bot, talk, yes } = await newBot(world, { sol: 0.2, usdc: 5 });
    const { data: { ask, order } } = await talk("market_buy", { action: "hire", service, request: "A haiku for a postcard.", max_sol: "0.05" });
    await world.market.cutOnSend();
    expect(await yes(ask)).toMatchObject({ ok: true, data: { state: "unknown" } });
    expect(await yes(ask)).toMatchObject({ ok: true, data: { state: "unknown" } });
    await world.market.cut(false);
    expect(await over(bot, ask)).toMatchObject({ state: "done" });
    const { id } = await eventually(async () => { await world.market.workOnce(); return bot.ctx.asks.list("open").find(row => row.kind === "pay"); }, "the question about the delivery", 60_000);
    await talk("market_answer", { ask: id, answer: "show" });
    await world.market.cutOnSend();
    expect(await yes(id)).toMatchObject({ ok: true, data: { state: "unknown" } });
    const status = await talk("market_status");
    expect(wordsOf(status)).toMatch(/On its way after a yes: Pay 0\.02 SOL for "Haiku Writer"/);
    expect(wordsOf(status)).not.toContain("not decided");
    expect(status.data.orders).toMatchObject([{ order, state: "delivered, the decision about it is on its way" }]);
    await world.market.cut(false);
    expect(await over(bot, id)).toMatchObject({ state: "done" });
    expect([await world.market.count("HireFromListingHumanless", "bot"), await world.market.count("AcceptTaskResult", "bot")]).toEqual([1, 1]);
  });

  it("money out goes out once or not at all when the background part or its wallet service is killed, whatever the moment", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { home, bot: first } = await newBot(world, { sol: 0.5, usdc: 50 });
    await first.stop();
    let bot = await runBot(world, home), before = 0n;
    const chat = await openChat(world, home), { talk } = conversation(world, (name, args) => chat.tool(name, args, "c".repeat(64)));
    for (const [who, after] of [["all", 0], ["all", 60], ["wallet", 30], ["all", 130], ["wallet", 120], ["all", 230]] as const) {
      const { data: { ask } } = await talk("market_wallet", { action: "send", to, amount: "2", asset: "USDC" });
      const state = () => (JSON.parse(readFileSync(home.paths.asks, "utf8")) as { asks: Ask[] }).asks.find(row => row.id === ask)!.state;
      await world.sleep(SOON_MS + 1_000);
      const yes = talk("market_answer", { ask, answer: "yes" });
      await eventually(() => state() !== "open", "the yes to be written down", 30_000);
      await new Promise(resolve => setTimeout(resolve, after));
      if (who === "wallet") await world.killWallet(home.paths); else await bot.kill();
      const answer = await yes;
      if (who === "all") bot = await runBot(world, home);
      const ended = () => !["approved", "unknown"].includes(state());
      // Killed between the signature and the send: nobody knows its end before the network cannot take it any more, two minutes later.
      await eventually(ended, "its end", 15_000).catch(() => world.sleep(120_000));
      await eventually(ended, "its end", 60_000);
      const status = await talk("market_status"), now = await world.market.usdc(to), went = now > before;
      expect([state(), now - before], `${who} ${after}`).toEqual(went ? ["done", 2_000_000n] : ["failed", 0n]);
      const [receipts, ends] = [true, false].map(is => [...answer.notices ?? [], ...status.notices ?? []].filter(({ text }) => /^Receipt for "Money out to .+"\nSent: 2\.00 USDC\n/.test(text) === is));
      // One receipt for what went, in whichever answer got through.
      expect(receipts, `${who} ${after}`).toHaveLength(went ? 1 : 0);
      if (ends!.length) expect(ends).toMatchObject([{ text: expect.stringMatching(went ? /^You said yes: .+ went out to / : /^You said yes, but it did not go through: .+ (?:Nothing was sent|The network did not take it\. The money is where it was)\.$/) }]);
      expect(status.data.pending).toBeUndefined();
      before = now;
    }
    await bot.stop();
    await chat.close();
  });
});
