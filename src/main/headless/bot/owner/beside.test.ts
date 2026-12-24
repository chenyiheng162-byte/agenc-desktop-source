/** Money of its person beside the bot's wallet, in a chat: seen, asked about once, and brought over. On the local marketplace. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolAnswer } from "../contract.js";
import { SOON_MS } from "../background/chat.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const words = (answer: ToolAnswer): string => answer.ok ? answer.text : answer.message;
type Row = { id: string; title: string };

describe.skipIf(worldMissing)("money beside the bot's wallet", () => {
  let world: World, bot: RunningBot, main: string;
  let told = "";
  const status = async () => { const answer = await bot.tool("market_status"); told = words(answer); return answer.data.asks as Row[]; }, show = () => bot.tool("market_wallet", { action: "show" });
  const say = async (ask: string, answer: string) => { await world.sleep(SOON_MS + 1_000); return bot.tool("market_answer", { ask, answer }); };
  const look = () => bot.ctx.reader.call("overview", { fresh: true });
  /** The person's own wallet as the AgenC screen left it. */
  beforeEach(async () => {
    world = await startWorld();
    bot = await startBot(world, world.newHome(), MODULES);
    // Nothing lies there in a wallet that the chat made.
    expect(words(await show())).not.toContain("before the chat");
    expect(await status()).toEqual([]);
    expect(told).toContain("Before it can work it needs about 0.06 SOL for the network");
    main = (await look()).main.address;
    await world.market.fund(main, 0.1);
    await world.market.fundUsdc(main, 5);
    await look();
  });
  afterEach(async () => { await stopBots(); await world.close(); });

  it("is named and asked about once, and one yes brings all of it over", async () => {
    await status();
    const [ask, ...more] = await status();
    expect(more).toEqual([]);
    expect(ask!.title).toBe("Bring over the person's 5.00 USDC and 0.1 SOL");
    // Nobody is sent to put money in while it lies there.
    expect(told).toMatch(/^1 request waits for a yes: Bring over the person's 5\.00 USDC and 0\.1 SOL \(ask-/);
    expect(told + words(await show())).not.toMatch(/Without SOL|To begin it needs/);
    expect(words(await show())).toContain(` In the wallet that was the person's own before the chat there is more: 5.00 USDC and 0.1 SOL. Whether it comes into the bot's wallet waits for their yes: market_answer, ask ${ask!.id}, answer show.`);
    const shown = words(await say(ask!.id, "show"));
    expect(shown).toMatch(/^Bring all money from the person's own wallet into the bot's wallet\?\nComes over: 5\.00 USDC and 0\.09\d+ SOL\nNetwork: 0\.00\d+ SOL\nStays there: at most 0\.00\d+ SOL, for the network\nTogether: 5\.00 USDC and 0\.0[\d]+ SOL\n/);
    const done = await say(ask!.id, "yes");
    expect(done).toMatchObject({ ok: true, data: { state: "done" } });
    expect(words(done)).toBe(`${/Comes over: (.+)/.exec(shown)![1]} came into the bot's wallet.`);
    expect(await world.market.usdc(bot.ctx.bot)).toBe(5_000_000n);
    expect(await world.market.balance(bot.ctx.bot)).toBeGreaterThan(90_000_000n);
    await look();
    expect(words(await show())).not.toContain("before the chat");
    expect(await status()).toEqual([]);
  });

  it("stays after a no, and is asked about again only when somebody asks about the wallet", async () => {
    const [ask] = await status();
    await say(ask!.id, "show");
    expect(words(await say(ask!.id, "no"))).toBe("Nothing was sent. That money stays where it is.");
    expect(await status()).toEqual([]);
    expect(words(await show())).toContain("there is more: 5.00 USDC and 0.1 SOL. It stays there, as they wanted.");
    await world.sleep(3 * 60_000);
    expect(await status()).toEqual([]);
    await show();
    expect(await status()).toHaveLength(1);
    expect(await world.market.usdc(main)).toBe(5_000_000n);
  });

  it("says what came over when the network goes away in the middle, and asks about the rest", async () => {
    const [ask] = await status();
    await say(ask!.id, "show");
    await world.market.cutOnSend("bot");
    expect((await say(ask!.id, "yes")).data.state).toBe("unknown");
    await world.market.cut(false, "bot");
    const said = await eventually(async () => (await bot.tool("market_status")).notices?.find(notice => notice.kind === "answered"), "the end of it", 60_000);
    expect(said.text).toContain("5.00 USDC came into the bot's wallet.");
    expect(await world.market.usdc(bot.ctx.bot)).toBe(5_000_000n);
    const rest = await eventually(async () => { await look(); return (await status())[0]; }, "the request for the rest", 60_000);
    expect(rest.title).toMatch(/^Bring over the person's 0\.09\d+ SOL$/);
    await say(rest.id, "show");
    expect(await say(rest.id, "yes")).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.balance(main)).toBeLessThan(2_000_000n);
  });
});
