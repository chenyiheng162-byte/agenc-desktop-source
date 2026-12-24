/** A bot whose wallet holds more than its work needs, with the genuine wallet service: the person hears it once and sends the rest home. */
import { afterAll, describe, expect, it } from "vitest";
import { killProcesses, stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";

let world: World | undefined;
afterAll(async () => { await stopBots(); killProcesses(); await world?.close(); }, 60_000);

describe.skipIf(worldMissing)("a wallet with 62.40 USDC", () => {
  it("is named beside the balance, and what the person wants home goes there with their own yes", async () => {
    world = await startWorld();
    const { home, bot, talk, yes } = await newBot(world, { sol: 0.1, usdc: 62.4 }), theirs = (await world.party("person", { sol: 0.1 })).address;
    const beside = async (args: Record<string, unknown>) => {
      const answer = await talk("market_wallet", args), notices = answer.notices ?? [];
      expect(answer.ok).toBe(true);
      await bot.ask("notice.shown", { ids: notices.map(({ id }) => id) });
      return notices.map(({ text }) => text).filter(text => text.startsWith("Your bot holds"));
    };
    expect(await eventually(async () => { const said = await beside({ action: "show" }); return said.length > 0 && said; }, "the word about it"))
      .toEqual(["Your bot holds 62.40 USDC. Keep only what it needs here. Tell me your own wallet's address and I send the rest there."]);
    expect(await beside({ action: "show" })).toEqual([]);
    // Nothing moves by itself. The person gives an address, reads the figures and says yes.
    expect(await world.market.usdc(home.config.bot)).toBe(62_400_000n);
    const question = await talk("market_wallet", { action: "send", to: theirs, asset: "USDC", amount: "42.40" });
    expect(question.data).toMatchObject({ state: "asked" });
    expect(wordsOf(question)).toContain(theirs);
    expect(question.notices ?? []).toEqual([]);
    expect(await yes(question.data!.ask as string)).toMatchObject({ ok: true });
    expect(await eventually(async () => await world!.market.usdc(theirs) === 42_400_000n)).toBe(true);
    expect(await beside({ action: "show" })).toEqual([]);
    expect(await beside({ action: "history" })).toEqual([]);
  }, 120_000);
});
