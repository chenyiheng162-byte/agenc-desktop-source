/** A person sends money and asks at once whether it is there. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("money that came in", { timeout: 120_000 }, () => {
  it("is in the next answer about the wallet, and one look at the network is enough for several answers", async () => {
    world = await startWorld();
    const { home, talk } = await newBot(world), { bot } = home.config;
    expect(wordsOf(await talk("market_wallet", { action: "show" }))).toContain("It has 0.00 USDC and 0 SOL.");
    await world.market.fund(bot, 0.1);
    await world.market.fundUsdc(bot, 5);
    await world.sleep(20_000);
    await world.market.calls();
    expect(wordsOf(await talk("market_wallet", { action: "show" }))).toMatch(/^It has 5\.00 USDC and 0\.1 SOL(?: \(about \$\d+\.\d\d\))?\./);
    expect(wordsOf(await talk("market_status"))).toContain("has 5.00 USDC and 0.1 SOL.");
    await talk("market_status");
    expect((await world.market.calls()).find(([method]) => method === "readRawAccounts")?.[1]).toBe(1);
    // A connection that is slow costs seconds, not the answer. It says that the balance can be from before.
    await world.sleep(20_000);
    await world.market.pace(9_000);
    const begun = performance.now();
    expect(wordsOf(await talk("market_status"))).toMatch(/^The balance is still being read, so it may be from before\. .*\n(?:.*\n)*The bot's wallet has 5\.00 USDC and 0\.1 SOL(?: \(about \$\d+\.\d\d\))?\./);
    expect(performance.now() - begun).toBeLessThan(15_000);
    await world.market.pace(0);
  });
});
