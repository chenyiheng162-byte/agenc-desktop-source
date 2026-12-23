/** Money decided in the chat, from one end to the other: two bots on one computer, figures that move under the question, a claim whose answer is lost, and a wallet that is not decided about here. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES } from "../registry.js";
import { killProcesses, openChat, runBot, startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf, type Answer } from "../testing/chat.js";
import { answers, eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

vi.setConfig({ testTimeout: 240_000 });
let world: World;
afterEach(async () => { await stopBots(); killProcesses(); await world?.close(); decideInChat(false); }, 60_000);
const asked = (said: Answer): string => { expect(said, wordsOf(said)).toMatchObject({ ok: true, data: { state: "asked" } }); return said.data.ask as string; };

describe.skipIf(worldMissing)("a step that takes a yes", () => {
  it("is asked for by one bot and answered through another, once, on the same computer", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix: "Three lines." });
    const { bot, home } = await newBot(world, { sol: 0.5, usdc: 20 });
    await bot.stop();
    const run = await runBot(world, home), chats = [await openChat(world, home), await openChat(world, home)] as const;
    // Each bot has a connector and a conversation of its own, and all of them one background part.
    const [first, second] = chats.map((chat, at) => (name: string, args: Record<string, unknown> = {}) => chat.tool(name, args, String(at).repeat(64))) as [Say, Say];
    type Say = (name: string, args?: Record<string, unknown>) => Promise<Answer>;
    const gone = () => world.market.usdc(to), hires = () => world.market.count("HireFromListingHumanless", "bot");

    const ask = asked(await first("market_wallet", { action: "send", to, amount: "2", asset: "USDC" }));
    await world.sleep(6_000);
    expect(wordsOf(await second("market_status"))).toContain(`1 request waits for a yes: Send 2.00 USDC out (${ask}).`);
    // This person was not told the figures in this chat yet.
    expect(wordsOf(await second("market_answer", { ask, answer: "yes" }))).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\.\nSend 2\.00 USDC out /);
    expect(await gone()).toBe(0n);
    await world.sleep(6_000);
    // Whoever comes second hears how it ended.
    for (const said of await Promise.all([first("market_answer", { ask, answer: "yes" }), second("market_answer", { ask, answer: "yes" })])) expect(said).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await gone()).toBe(2_000_000n);

    const hire = () => first("market_buy", { action: "hire", service, request: "A haiku about rain.", max_sol: "0.05" }), order = asked(await hire());
    await world.sleep(6_000);
    expect(await second("market_answer", { ask: order, answer: "no" })).toMatchObject({ ok: true, data: { state: "declined" } });
    expect(wordsOf(await first("market_answer", { ask: order, answer: "yes" }))).toMatch(/^Nothing was sent\. It was answered with no before\./);
    await world.sleep(20_000);
    const again = asked(await hire());
    expect(again).not.toBe(order);
    await world.sleep(6_000);
    expect(await first("market_answer", { ask: again, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    await world.sleep(60_000);
    expect([await gone(), await hires()]).toEqual([2_000_000n, 1]);
    for (const chat of chats) await chat.close();
    await run.stop();
  });

  it("orders for the price and the words that were told, and for no others", async () => {
    world = await startWorld();
    const NAME = "Three boat names", seller = await world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") });
    const { bot, home, talk, yes } = await newBot(world, { sol: 0.5, usdc: 20 }), has = () => world.market.usdc(home.config.bot);
    const offer = async (usdc: string, summary = "Three names for your boat.") => {
      const id = await seller.offer({ name: NAME, summary, usdc, places: 5 });
      await eventually(async () => (await bot.ctx.wallet.call("market.find", { query: NAME })).services.some(row => row.name === NAME && row.price.units === String(Number(usdc) * 1e6) && JSON.stringify(row).includes(summary)), "the service as it is now", 60_000);
      return id;
    };
    let number = 0;
    const service = await offer("1.00"), ask = async () => asked(await talk("market_buy", { action: "hire", service, request: `Names for a small blue boat, number ${++number}.` }));
    for (const now of [["3.00"], ["2.00"], ["2.00", "One name for your boat."]] as [string, string?][]) {
      const open = await ask();
      await offer(...now);
      expect(wordsOf(await yes(open)), now.join(" ")).toBe("The price or the terms changed. Nothing was sent.");
      expect(await has()).toBe(20_000_000n);
    }
    // The money goes elsewhere between the question and the yes.
    const open = await ask(), { data } = await talk("market_wallet", { action: "send", to: seller.main, amount: "19", asset: "USDC" });
    expect(await yes(data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await yes(open)).toMatchObject({ ok: false, error: "low_money", message: expect.stringContaining("Nothing was sent.") });
    // It waits, and once the money is there the same yes orders.
    await world.market.fundUsdc(home.config.bot, 5);
    expect(await yes(open)).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await has()).toBe(4_000_000n);
  });

  it.each(["loseAnswers", "cutOnSend", "dropSends"] as const)("puts down the deposit of a job once, and says so, when the network does this to the claim: %s", async fault => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), { home, talk, yes } = await newBot(world, { sol: 0.3, usdc: 20 });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 100_000 });
    const has = () => world.market.usdc(home.config.bot), claims = () => world.market.count("ClaimTaskWithJobSpec", "bot");
    const take = (task: string, state: string) => eventually(async () => { const said = await talk("market_work", { action: "take", task }); return said.data?.state === state && said; }, `the job ${state}`, 60_000);
    // The registration comes first, so that only the claim meets the fault.
    const { data: { job } } = await take((await buyer.post({ request: "Name one bird.", usdc: "1.00" })).task!, "yours");
    await talk("market_work", { action: "deliver", job, text: "The tern." });
    const { task } = await buyer.post({ request: "Name one fish of the North Sea.", usdc: "12.00" });
    const ask = (await take(task!, "asked")).data.ask as string;
    expect([await has(), await claims()]).toEqual([20_000_000n, 1]);
    await (fault === "cutOnSend" ? world.market.cutOnSend("bot") : world.market[fault](fault === "dropSends" ? 1 : 3, "bot"));
    const said = await yes(ask);
    expect(["done", "unknown"]).toContain(said.data?.state);
    await world.market.cut(false, "bot");
    const status = await eventually(async () => { const now = await talk("market_status"); return !(now.data as { pending?: object[] }).pending?.length && now; }, "the end of the claim", 60_000);
    // A claim that never left this computer is made once more with the same yes. One that did is only looked up.
    expect([await claims(), await has()]).toEqual([2, 18_800_000n]);
    const words = [wordsOf(said), wordsOf(status), ...(status.notices ?? []).map(({ text }) => text)].join("\n");
    expect(words).toContain("\"Name one fish of the North Sea\" is in hand and not handed in.");
  });

  it("moves nothing where the wallet has a passphrase of its person: the chat points to the screen, and only switches off", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), home = await world.enrolledHome({ sol: 0.5, usdc: 5 }), bot = await startBot(world, home, MODULES), { talk } = chatWith(world, bot);
    const SCREEN = { ok: false, error: "off", message: expect.stringMatching(/^This wallet has a passphrase of its own, so that is done on the AgenC screen\. /) };
    await bot.mayWork({ until: world.now() + 86_400_000, networkLamports: "50000000", work: { kinds: ["text"], minPayCents: 50, perJobCents: 100, totalCents: 300, jobs: 2 }, buy: null });
    const ask = bot.ctx.asks.open({ kind: "send", subject: "USDC", title: "Send 1.00 USDC out", reason: "", by: "chat-1", data: { to, asset: "USDC", units: "1000000" } }).id;
    for (const answer of ["show", "yes", "no"]) { await world.sleep(6_000); expect(await talk("market_answer", { ask, answer }), answer).toMatchObject(SCREEN); }
    for (const args of [{ action: "send", to, amount: "1", asset: "USDC" }, { action: "limits", jobs: 5 }, { action: "stop_working" }]) expect(await talk("market_wallet", args), args.action).toMatchObject(SCREEN);
    const shown = await talk("market_wallet", { action: "show" });
    expect(wordsOf(shown)).toContain("the AgenC screen shows where to send money, right after the passphrase.");
    expect(JSON.stringify(shown)).not.toContain(home.config.bot);
    expect([(await bot.ask("limits.get")).state, bot.ctx.asks.get(ask)!.state, await world.market.usdc(to)]).toEqual(["on", "open", 0n]);
    expect(await talk("market_wallet", { action: "limits_off" })).toMatchObject({ ok: true, data: { state: "off" } });
    expect((await bot.ask("limits.get")).state).toBe("off");
  });
});
