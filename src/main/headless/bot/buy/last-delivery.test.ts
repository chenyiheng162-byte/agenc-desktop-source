/** The marketplace allows two wishes for changes. With the third delivery nobody is asked what should be different any more. */
import { afterEach, describe, expect, it } from "vitest";
import { MODULES } from "../registry.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, worldMissing } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { scene, type Scene } from "../work/testing/scene.js";

describe.skipIf(worldMissing)("the last delivery of an order", { timeout: 240_000 }, () => {
  let trial: Scene;
  afterEach(async () => { await trial?.close(); decideInChat(false); }, 40_000);

  it("can be paid or turned down, and every word about it says only that", async () => {
    // Somebody else's bot does the work.
    trial = await scene({ modules: MODULES });
    const { bot, talk, yes, no } = await newBot(trial.world, { sol: 1, usdc: 5 }, { name: "second" });
    const { data } = await talk("market_buy", { action: "post", title: "A haiku", request: "Write a haiku about snow.", reward_usdc: "1.00", deliver_hours: 24, review_hours: 24 }), order = data.order as string;
    await yes(data.ask);
    const task = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId, limit: 10 })).jobs.find(row => row.status === "waiting" && row.task)?.task, "the order");
    const { data: { job } } = await eventually(async () => { const got = await trial.work("take", { task }); return got.data?.state === "yours" && got; }, "the job in hand", 60_000);
    const said: string[] = [];
    /** The next delivery, as the person is shown it. */
    const read = async (round: number) => {
      expect(await trial.work("deliver", { job, text: `Snow, text ${round}` })).toMatchObject({ data: { state: "sent" } });
      return eventually(async () => {
        const now = await talk("market_buy", { action: "read", order });
        said.push(...(now.notices ?? []).map(notice => notice.text));
        return now.data?.state === "asked" && now.data.delivery.text.includes(`text ${round}`) && now;
      }, "the delivery", 60_000);
    };
    const wish = (round: number) => talk("market_buy", { action: "changes", order, reason: `Please write it once more, ${round}.` });
    for (const round of [1, 2]) {
      const shown = await read(round);
      expect(wordsOf(shown)).toContain("Shall I pay 1.00 USDC for it, or what should be different? ");
      expect(shown.data).not.toHaveProperty("no_more_changes");
      expect(await yes((await wish(round)).data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
      await eventually(async () => (await trial.work("read", { job })).data?.state === "yours", "the wish to arrive", 60_000);
    }

    const last = await read(3);
    expect(wordsOf(last)).toContain("Shall I pay 1.00 USDC for it? Changes were asked for twice, so say that no more are possible and that it can only be turned down instead. ");
    // A yes to a choice of two is no clear yes, and a wish is no wish about the bot's own words.
    expect(wordsOf(last)).toContain("is always about the delivery and never about your message: tell them once more that no changes are possible, and what is. ");
    expect(wordsOf(last)).not.toContain("or turn it down?");
    expect(wordsOf(last)).not.toMatch(/different|action changes/);
    expect(last.data.no_more_changes).toBe(true);
    expect(await wish(3)).toMatchObject({ ok: false, message: "Changes were asked for twice already. This delivery can only be paid or turned down." });
    // After a no as well.
    expect(wordsOf(await no(last.data.ask))).toMatch(/ call market_buy now, with their words as reason: action turn_down to refuse it\. If not, ask them\.$/);
    said.push(...(await talk("market_status")).notices?.map(notice => notice.text) ?? []);
    // Whoever read it hears of it nowhere else, and in the list what can still be done with it.
    expect(said.filter(text => text.includes("was delivered"))).toEqual([]);
    expect(wordsOf(last)).toMatch(/^The new version of "A haiku" was delivered\. /);
    expect(wordsOf(await talk("market_buy", { action: "list" }))).toContain("The new version of \"A haiku\" was delivered. Read it, then pay or turn it down. ");
    expect(await yes((await talk("market_buy", { action: "pay", order })).data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    expect([await trial.world.market.count("RequestChanges"), await trial.world.market.count("AcceptTaskResult")]).toEqual([2, 1]);
  });
});
