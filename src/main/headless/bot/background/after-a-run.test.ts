/** A routine and its person share one conversation. No word counts while the run goes on, and the person who answers what it told them is heard. */
import { afterEach, describe, expect, it } from "vitest";
import { stopBots } from "../testing/bot.js";
import { newBot } from "../testing/chat.js";
import { eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

let world: World;
afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);
const NOBODY = { ok: false, error: "bad_input", message: expect.stringMatching(/^This is a run of a routine, so nobody is here /) };

describe.skipIf(worldMissing)("the answer to what a routine told", { timeout: 180_000 }, () => {
  it("counts twenty seconds after the run's last call, and never in the run, also while it does a job", async () => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), { talk } = await newBot(world, { sol: 0.3, usdc: 5 }), gone = () => world.market.usdc(buyer.main);
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
    const { task } = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await eventually(async () => (await talk("market_work", { action: "take", task: task! })).data?.state === "yours", "the job", 60_000);
    const { data: { ask } } = await talk("market_wallet", { action: "send", to: buyer.main, amount: "2", asset: "USDC" });
    const yes = () => talk("market_answer", { ask, answer: "yes" });

    // The run looks around, does the job for five minutes and hands it in. At no moment is a yes in it the person's.
    await talk("market_status", { routine: true });
    const { data: { job } } = await talk("market_work", { action: "read" });
    await talk("market_answer", { ask, answer: "show" });
    await world.sleep(5 * 60_000);
    // Whoever wrote it just now hears when it counts.
    expect(await yes()).toMatchObject({ ...NOBODY, message: expect.stringMatching(/ Please write it once more in (?:4|5) minutes, so soon after a routine it does not count yet\./) });
    expect(await talk("market_work", { action: "deliver", job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    await world.sleep(8_000);
    expect(await yes()).toMatchObject({ ...NOBODY, message: expect.stringMatching(/ Please write it once more in half a minute, /) });
    expect(await talk("market_wallet", { action: "new" })).toMatchObject(NOBODY);
    expect(await gone()).toBe(0n);

    // Then it tells the person what waits, and they answer.
    await world.sleep(21_000);
    expect(await yes()).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await gone()).toBe(2_000_000n);
    expect(await talk("market_wallet", { action: "new" })).toMatchObject({ ok: true, data: { state: "asked" } });
  });
});
