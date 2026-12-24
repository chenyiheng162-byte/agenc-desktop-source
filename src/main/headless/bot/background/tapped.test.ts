/** A tap on a card when things go wrong around it, on a local chain: it sends once or not at all, and what the person hears is what the chain has. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectBot } from "../channel/client.js";
import { BotFailure } from "../contract.js";
import { killProcesses, runBot, stopBots } from "../testing/bot.js";
import { cardChat, toBot, type CardChat } from "../testing/cards.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import type { LiveClient } from "./ensure.js";

vi.setConfig({ testTimeout: 240_000 });
let world: World, chats: CardChat[] = [];
afterEach(async () => { for (const chat of chats.splice(0)) await chat.close(); await stopBots(); killProcesses(); await world?.close(); decideInChat(false); }, 60_000);
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** What the next answers say about cards. */
const told = async (chat: CardChat): Promise<string[]> => ((await chat.tool("market_status")).notices ?? []).filter(({ kind }) => kind === "answered").map(({ text }) => text);

describe.skipIf(worldMissing)("a tap for money out", () => {
  it.each([["whose call still waits", 40_000], ["whose call is over", 200]])("%s counts once or not at all when the background part is killed after it", async (_what, waitMs) => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), { bot, home } = await newBot(world, { sol: 0.5, usdc: 60 });
    await bot.stop();
    let run = await runBot(world, home);
    const connect = async () => { const live = await connectBot(home.paths, "connector").catch(() => null); if (!live) throw new BotFailure("starting", "AgenC is still starting.", "later"); return live as LiveClient; };
    for (const [round, ms] of [0, 60, 150, 300, 700].entries()) {
      const chat = await cardChat({ paths: home.paths, version: "1", connect, times: { waitMs, soonMs: 100 } }), before = await world.market.usdc(to), amount = `${round + 1}.00`;
      chats.push(chat);
      const answered = chat.tool("market_wallet", { action: "send", to, amount, asset: "USDC" }), card = await chat.card();
      if (waitMs < 1_000) await answered;
      await wait(150);
      card.tap("accept");
      await wait(ms);
      await run.kill();
      run = await runBot(world, home);
      // Each word is told once, and the end can come before the word about the card.
      const heard: string[] = [], hears = async (test: (text: string) => boolean) => { heard.push(...await told(chat)); return heard.filter(test).at(-1); };
      let said = waitMs < 1_000 ? await eventually(() => hears(text => text.startsWith("On the card")), "the word about it", 60_000) : wordsOf(await answered);
      // On a busy computer the call can be over before the new background part knows the end. Then another answer says it.
      if (said.includes(" is being carried out now.")) said = await eventually(() => hears(text => !text.includes(" is being carried out now.")), "the word about the end", 60_000);
      const gone = await world.market.usdc(to) - before;
      expect(said, `${ms} ms`).toMatch(gone === 0n ? /Nothing was sent\.$/ : new RegExp(`${amount.replace(".", "\\.")} USDC went out to `));
      expect(gone === 0n || gone === BigInt(round + 1) * 1_000_000n, `${ms} ms: ${gone}`).toBe(true);
      await world.sleep(60_000);
      expect(await world.market.usdc(to) - before).toBe(gone);
      await chat.close();
      chats = [];
    }
    await run.stop();
  });

  it("is one yes with the word in the chat and with a tap in another chat, and a no in between holds", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), { bot, home } = await newBot(world, { sol: 0.5, usdc: 60 });
    const open = async () => { const chat = await cardChat({ paths: home.paths, version: "1", connect: toBot(() => bot), times: { waitMs: 200, soonMs: 100 } }); chats.push(chat); return chat; };
    const [here, there] = [await open(), await open()], gone = () => world.market.usdc(to);
    const ask = async (amount: string) => {
      const { data } = await here.tool("market_wallet", { action: "send", to, amount, asset: "USDC" }), card = await here.card();
      await there.tool("market_answer", { ask: data.ask, answer: "show" }, "the other conversation");
      return { ask: data.ask as string, card, other: await there.card() };
    };
    const one = await ask("1");
    await wait(5_100);
    const words = here.tool("market_answer", { ask: one.ask, answer: "yes" });
    one.card.tap("accept");
    expect(await words).toMatchObject({ ok: true, data: { state: "done" } });
    await eventually(async () => (await told(here)).length, "the word about the tap");
    expect(await gone()).toBe(1_000_000n);

    const two = await ask("2");
    await wait(150);
    two.card.tap("accept");
    two.other.tap("accept");
    await eventually(async () => await gone() === 3_000_000n, "the money", 30_000);
    await wait(1_000);
    expect(await told(here)).toEqual([expect.stringMatching(/^On the card the person said yes: Send 2\.00 USDC out of the bot's wallet\. 2\.00 USDC went out to /)]);

    const three = await ask("3");
    await wait(150);
    expect(await there.tool("market_answer", { ask: three.ask, answer: "no" }, "the other conversation")).toMatchObject({ ok: true, data: { state: "declined" } });
    three.card.tap("accept");
    expect(await eventually(async () => (await told(here)).find(text => text.includes("said yes")), "the word about the yes")).toMatch(/ Nothing was sent\. It was answered with no before\./);
    expect(await gone()).toBe(3_000_000n);
  });
});
