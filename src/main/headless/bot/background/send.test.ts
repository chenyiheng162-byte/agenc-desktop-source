/** Money out of the bot's wallet, asked for in the chat: what the question says, and what goes. */
import { afterEach, describe, expect, it } from "vitest";
import { AS_IT_STANDS } from "../receipt.js";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

describe.skipIf(worldMissing)("money out", { timeout: 120_000 }, () => {
  it("names the whole sum of any size, and leaves out only a network fee of a hundredth of a cent", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { talk, yes } = await newBot(world, { sol: 25, usdc: 20 });
    const before = await world.market.balance(to);
    for (const [amount, asset, together] of [["10", "SOL", "10.000005 SOL"], ["0.5", "SOL", "0.500005 SOL"], ["10", "USDC", "10.00 USDC and 0.00204428 SOL"]]) {
      const asked = await talk("market_wallet", { action: "send", to, amount, asset });
      expect(wordsOf(asked)).toContain(`\nTogether: ${together}\n`);
      expect(await yes(asked.data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    }
    expect([await world.market.balance(to) - before, await world.market.usdc(to)]).toEqual([10_500_000_000n, 10_000_000n]);
    // This address has USDC now, so only the fee is left.
    expect(wordsOf(await talk("market_wallet", { action: "send", to, amount: "10", asset: "USDC" }))).toContain("\nTogether: 10.00 USDC\n");
  });

  it("comes with its receipt in the answer to the yes, once, and the one asked for later has what the network took", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), { bot, talk, yes } = await newBot(world, { sol: 0.4, usdc: 5 }), short = `${to.slice(0, 5)}…${to.slice(-5)}`;
    // Nothing is final before the answer is out.
    await world.market.finalize(false);
    const { data: { ask } } = await talk("market_wallet", { action: "send", to, amount: "2.50", asset: "USDC" });
    // It waits behind no other news.
    for (let i = 0; i < 4; i++) bot.ctx.notices.add({ id: `news:${i}`, kind: "attention", text: `News ${i}.` });
    const answer = await yes(ask), lines = answer.notices!.at(-1)!.text.split("\n");
    expect(answer.notices).toHaveLength(5);
    await bot.ask("notice.shown", { ids: answer.notices!.map(({ id }) => id) });
    expect(lines).toEqual([`Receipt for "Money out to ${short}"`, "Sent: 2.50 USDC", "Status: confirmed on Solana", expect.stringMatching(/^When: \w+ \d+, \d{4}, \d\d:\d\d UTC$/),
      expect.stringMatching(/^Transaction: \[Solana transaction\]\(https:\/\/explorer\.solana\.com\/tx\/[1-9A-HJ-NP-Za-km-z]{80,88}\)$/), AS_IT_STANDS]);
    expect(wordsOf(answer)).toMatch(new RegExp(`^2\\.50 USDC went out to ${short}\\. The bot's wallet still has 2\\.50 USDC and `));
    for (let i = 0; i < 2; i++) expect((await talk("market_status")).notices ?? []).toEqual([]);
    // The same payment, with what is in the records by now. It says final only when it is.
    const fee = "Network fee: 0.000005 SOL, and 0.00203928 SOL because this address never had USDC", transaction = lines[4]!, again = async (which?: string) => wordsOf(await talk("market_wallet", { action: "receipt", ...(which && { which }) })).split("\n");
    expect(await again()).toEqual([...lines.slice(0, 2), fee, "Status: confirmed on Solana", expect.stringMatching(/^When: /), transaction, AS_IT_STANDS]);
    await world.market.finalize(true);
    for (const which of ["2.50", "money out", short]) expect((await again(which)).slice(0, 6), which).toEqual([...lines.slice(0, 2), fee, "Status: final on Solana", expect.stringMatching(/^When: /), transaction]);
    expect(bot.ctx.notices.unsaid()).toBe(0);
  });

  it("is no question where it cannot go: the answer says what can, and nothing waits for a yes afterwards", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 });
    const { home, bot, talk } = await newBot(world, { sol: 0.2, usdc: 2 });
    const send = async (args: Record<string, unknown>) => { const said = await talk("market_wallet", { action: "send", to, amount: "1", asset: "USDC", ...args }); return `${said.ok ? "ok" : said.error}: ${wordsOf(said)}`; };
    expect(await send({ amount: "100" })).toBe("low_money: At most 2.00 USDC can go out of the bot's wallet now. Nothing was sent. Ask the person for a smaller amount, or whether all of it goes.");
    expect(await send({ amount: "0.3", asset: "SOL" })).toMatch(/^low_money: At most 0\.19\d+ SOL can go out of the bot's wallet now\. Nothing was sent\./);
    expect(await send({ to: home.config.bot })).toMatch(/^bad_input: That is the bot's own wallet\. Ask the person for the address of another one\.$/);
    for (const wrong of ["1".repeat(44), to.slice(0, -4), `${to} please`, "person.sol", "0x52908400098527886E0F7030069857D2E4169EE7", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]) expect(await send({ to: wrong }), wrong).toMatch(/^bad_input: .*[Aa]ddress/);
    for (const amount of ["0", "-1", "half", "1.2345678", "1e3", ""]) expect(await send({ amount }), amount).toMatch(/^bad_input: /);
    expect(bot.ctx.asks.list("open")).toEqual([]);
    expect(wordsOf(await talk("market_status"))).not.toContain("for a yes");
    // Without any SOL its USDC cannot move. That is said with where the SOL goes.
    await world.market.setBalance(home.config.bot, 0n);
    expect(await send({})).toMatch(new RegExp(`^low_money: The bot's wallet needs more SOL .+ Nothing was sent\\. The person sends it on Solana to ${home.config.bot}, the bot's own wallet\\.$`));
    expect([await world.market.usdc(to), bot.ctx.asks.list("open").length]).toEqual([0n, 0]);
  });
});
