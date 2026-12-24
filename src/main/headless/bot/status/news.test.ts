/** The other side acts while nobody looks. The first answer to "what is going on" has to know it, not the one two minutes later. */
import { afterEach, describe, expect, it } from "vitest";
import { forgetDesks } from "../buy/module.js";
import { hand, listener, placed, take, worker } from "../buy/testing.js";
import { MODULES } from "../registry.js";
import { eventually, worldMissing } from "../testing/world.js";
import { scene, type Scene } from "../work/testing/scene.js";
import { firstLine } from "../testing/words.js";

let at: Scene | undefined;
afterEach(async () => { await at?.close(); forgetDesks(); at = undefined; }, 40_000);
const words = (answer: object) => (answer as { text: string }).text;

// slow: the wallet service looks by itself once a minute, as it does for people.
describe.skipIf(worldMissing)("what others did meanwhile", { timeout: 180_000 }, () => {
  it("is in the first status: the buyer paid, or wants changes", async () => {
    const { buyer, bot, work } = at = await scene({ slow: true, modules: MODULES });
    const delivered = async (request: string) => {
      const { id } = await buyer.post({ request, usdc: "1.00" });
      const got = await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.data?.state === "yours" && said; }, "the job in hand", 60_000);
      expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
      return { id, job: got.data.job as string };
    };
    const first = await delivered("Name one bird of the coast.");
    expect((await buyer.approve(first.id)).status).toBe("paid");
    const paid = await bot.tool("market_status");
    expect(paid.notices?.map(notice => firstLine(notice.text))).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
    expect(paid.data).toMatchObject({ jobs: [], paid: [{ way: "received", amount: "0.95 USDC" }] });

    const second = await delivered("Name one bird of the moor.");
    await buyer.decide(second.id, "change", "Please add its Latin name.");
    const back = await bot.tool("market_status");
    expect(words(back)).toMatch(/^"Name one bird of the moor" is in hand and not handed in\. /);
    expect(back.data).toMatchObject({ jobs: [{ job: second.job, busy: true }] });
  });

  it("is in the first status also while the network still confirms the payment, and its notice in the next one", async () => {
    const { world, buyer, bot, work } = at = await scene({ slow: true, modules: MODULES });
    const { id } = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.data?.state === "yours" && said; }, "the job in hand", 60_000);
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    // Its buyer has the next step. The wallet service looks at such a job again after ten seconds.
    expect(await bot.ctx.news()).toBe(true);
    await at.sleep(11_000);
    await world.market.finalize(false);
    expect((await buyer.approve(id)).status).toBe("paid");
    for (let i = 0; i < 2; i++) {
      const early = await bot.tool("market_status");
      expect(early.notices ?? []).toEqual([]);
      expect(words(early)).toMatch(/^Paid, and the network still confirms it: "Name one bird of the coast", 0\.95 USDC\. Ask for market_status once more before you answer, /);
      expect(words(early)).not.toMatch(/Nothing new|Jobs in hand/);
      expect(early.data).toMatchObject({ jobs: [{ job: got.data.job, busy: false }], paid: [], deposits: [] });
      expect(await bot.ctx.news()).toBe(true);
    }
    await world.market.finalize(true);
    const paid = await bot.tool("market_status");
    expect(paid.notices?.map(notice => firstLine(notice.text))).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
    expect(words(paid)).not.toContain("still confirms");
    expect(paid.data).toMatchObject({ jobs: [], paid: [{ way: "received", amount: "0.95 USDC" }] });
    expect(await bot.ctx.news()).toBe(false);
  });

  it("the pay that came while the computer slept is told once, with its name and what is left of it: whatever was asked first, or in a routine", async () => {
    const { buyer, bot, work } = at = await scene({ slow: true, modules: MODULES }), { lines, ask } = listener(bot);
    const told = (bird: string) => lines.map(firstLine).filter(line => line.startsWith("Payment received") && line.includes(bird) && line.endsWith("It is final."));
    const firsts = [["tern", () => ask("market_buy", { action: "list" })], ["crane", () => bot.ask("news")], ["snipe", () => ask("market_status", { routine: true })]] as const;
    for (const [bird, first] of firsts) {
      const { id } = await buyer.post({ request: `Say whether the ${bird} can swim.`, usdc: "1.00" });
      const got = await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.data?.state === "yours" && said; }, "the job in hand", 60_000);
      expect(await work("deliver", { job: got.data.job, text: "It can." })).toMatchObject({ data: { state: "sent" } });
      expect((await buyer.approve(id)).status).toBe("paid");
      await at.sleep(2 * 3_600_000);
      const said = await first();
      // A search for something else is answered in the connector. This is what it puts in front.
      if (said && "late" in said) { lines.push(...said.notices.map(({ text }) => text)); await bot.ask("notice.shown", { ids: said.notices.map(notice => notice.id) }); }
      expect(told(bird)).toEqual([`Payment received: 0.95 USDC for "Say whether the ${bird} can swim". It is final.`]);
      await ask("market_status");
      await ask("market_wallet", { action: "show" });
      expect(told(bird)).toHaveLength(1);
    }
  });

  it("is in the first status: somebody took the order, and delivered it", async () => {
    const { world, bot } = at = await scene({ slow: true, modules: MODULES, money: { sol: 1, usdc: 8 } });
    const other = await worker(await world.party("worker", { sol: 1, usdc: 5 }));
    const { order, task } = await placed(bot, { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 });
    await take(other, task);
    expect((await bot.tool("market_status")).data).toMatchObject({ orders: [{ order, state: "in work" }] });
    expect(await bot.ctx.news()).toBe(true);
    await hand(other, task, "Smoke\nAsh");
    await at.sleep(11_000);
    expect(words(await bot.tool("market_status"))).toMatch(/^"Ten names for a cat" is delivered and not decided\. Look now: market_buy with action read and order /);
  });
});
