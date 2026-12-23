/** The other side acts while nobody looks. The first answer to "what is going on" has to know it, not the one two minutes later. */
import { afterEach, describe, expect, it } from "vitest";
import { forgetDesks } from "../buy/module.js";
import { hand, placed, take, worker } from "../buy/testing.js";
import { MODULES } from "../registry.js";
import { eventually, worldMissing } from "../testing/world.js";
import { scene, type Scene } from "../work/testing/scene.js";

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
    expect(paid.notices?.map(notice => notice.text)).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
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
    await world.market.finalize(false);
    expect((await buyer.approve(id)).status).toBe("paid");
    for (let i = 0; i < 2; i++) {
      const early = await bot.tool("market_status");
      expect(early.notices ?? []).toEqual([]);
      expect(words(early)).toMatch(/^Paid, and the network still confirms it: "Name one bird of the coast", 0\.95 USDC\. Ask for market_status once more before you answer, /);
      expect(words(early)).not.toMatch(/Nothing new|Jobs in hand/);
      expect(early.data).toMatchObject({ jobs: [{ job: got.data.job, busy: false }], paid: [], deposits: [] });
    }
    await world.market.finalize(true);
    const paid = await bot.tool("market_status");
    expect(paid.notices?.map(notice => notice.text)).toEqual(['Payment received: 0.95 USDC for "Name one bird of the coast". It is final.']);
    expect(words(paid)).not.toContain("still confirms");
    expect(paid.data).toMatchObject({ jobs: [], paid: [{ way: "received", amount: "0.95 USDC" }] });
  });

  it("is in the first status: somebody took the order, and delivered it", async () => {
    const { world, bot } = at = await scene({ slow: true, modules: MODULES, money: { sol: 1, usdc: 8 } });
    const other = await worker(await world.party("worker", { sol: 1, usdc: 5 }));
    const { order, task } = await placed(bot, { action: "post", title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 });
    await take(other, task);
    expect((await bot.tool("market_status")).data).toMatchObject({ orders: [{ order, state: "in work" }] });
    await hand(other, task, "Smoke\nAsh");
    await at.sleep(11_000);
    expect(words(await bot.tool("market_status"))).toMatch(/^"Ten names for a cat" is delivered and not decided\. Look now: market_buy with action read and order /);
  });
});
