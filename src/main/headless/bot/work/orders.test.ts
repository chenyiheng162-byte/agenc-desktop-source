/** An order for one of the bot's own services, done by hand like any other job. How it is offered is in sell/. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES } from "../registry.js";
import { eventually, worldMissing } from "../testing/world.js";
import { NOT_OUTSIDE } from "../words.js";
import { scene, type Scene } from "./testing/scene.js";

let at: Scene | undefined;
afterEach(async () => { await at?.close(); at = undefined; }, 40_000);

describe.skipIf(worldMissing)("an order for an own service", () => {
  it("comes before better paid jobs, is taken once, handed in by the bot and paid", async () => {
    const { world, buyer, bot, work, once, states, notice } = at = await scene({ modules: MODULES });
    await world.market.fundUsdc(buyer.main, 20);
    const offered = await bot.tool("market_sell", { action: "offer", name: "Haiku writer", summary: "A haiku about your topic, in English.", price_usdc: "1.00", needs: ["A topic"], gives: ["A haiku of three lines"] });
    expect(offered).toMatchObject({ ok: true, data: { state: "asked" } });
    await bot.yes(offered.data.ask);
    // It is on offer while the bot waits for work.
    const listing = await eventually(async () => {
      await work("next", { wait_seconds: 3 });
      const offer = (await bot.ctx.reader.call("overview", { localOnly: true })).agents.find(agent => agent.id === bot.ctx.agentId)?.earn.offers[0];
      return offer?.status === "live" && offer.listing;
    }, "the service to be on offer", 60_000);
    const waiting = eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.ok && said.data.state === "yours" && said; }, "the order", 90_000);
    const order = await buyer.hire(listing, "A haiku about a pier in winter.\n\nA topic: a pier in winter");
    const got = await waiting;
    expect(got.data.text).toContain("A haiku about a pier in winter.");
    expect(bot.ctx.events.last("work", 1)[0]).toMatchObject({ from: "service", state: "given" });
    const sent = await work("deliver", { job: got.data.job, text: "The pier holds its breath.\nIce writes on the wooden rail.\nOne gull turns the page." });
    expect(sent).toMatchObject({ ok: true, data: { state: "sent" } });
    expect((sent as unknown as { text: string }).text).toContain("It pays 0.95 USDC.");
    expect((await buyer.approve(order.id)).status).toBe("paid");
    expect(await notice("paid")).toContain("Payment received: 0.95 USDC");
    expect(states()).toEqual(["claimed", "given", "delivered"]);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 200_000);

  it("carries the buyer’s topic, language and checks through an empty first wallet view", async () => {
    const { world, buyer, bot, work, once } = at = await scene({ modules: MODULES });
    await world.market.fundUsdc(buyer.main, 20);
    const offered = await bot.tool("market_sell", { action: "offer", name: "讲笑话", summary: "我会写一个简短的中文笑话。", price_usdc: "1.00", needs: ["主题"], gives: ["一则笑话"] });
    await bot.yes(offered.data.ask);
    const listing = await eventually(async () => {
      await work("wait", { wait_seconds: 3 });
      const offer = (await bot.ctx.reader.call("overview", { localOnly: true })).agents.find(agent => agent.id === bot.ctx.agentId)?.earn.offers[0];
      return offer?.status === "live" && offer.listing;
    }, "the service to be on offer", 60_000);
    const request = "Write an original joke in Simplified Chinese about an AI agent’s first day at work.";
    const acceptance = ["End with a twist.", "只发笑话正文，不用解释。"];
    const buyerOrder = await buyer.hire(listing, request, { acceptance });
    const { wallet } = bot.ctx, real = wallet.call.bind(wallet) as (method: string, params: object) => Promise<unknown>;
    let blank = 0;
    const spy = vi.spyOn(wallet, "call").mockImplementation((async (method: string, params: object) => {
      const result = await real(method, params);
      if (method !== "jobs.get") return result;
      const view = result as { job: { task?: string } };
      if (view.job.task !== buyerOrder.task) return result;
      blank++;
      return { job: { ...view.job, request: "", acceptance: [] } };
    }) as never);
    try {
      const got = await work("wait", { wait_seconds: 40 });
      expect(blank).toBeGreaterThan(0);
      expect(got).toMatchObject({ ok: true, data: { state: "yours", task: buyerOrder.task, text: request,
        service: { name: "讲笑话" }, checks: expect.arrayContaining(acceptance.map(s => s.normalize("NFKC"))) } });
      expect(got).toMatchObject({ text: expect.stringContaining("data.checks") });
    } finally { spy.mockRestore(); }
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 200_000);

  it("is taken by the same wait when the first look came before its text", async () => {
    const { world, buyer, bot, work, once } = at = await scene({ modules: MODULES });
    await world.market.fundUsdc(buyer.main, 20);
    const offered = await bot.tool("market_sell", { action: "offer", name: "Haiku writer", summary: "A haiku about your topic, in English.", price_usdc: "1.00", needs: ["A topic"], gives: ["A haiku of three lines"] });
    await bot.yes(offered.data.ask);
    const listing = await eventually(async () => {
      await work("wait", { wait_seconds: 3 });
      const offer = (await bot.ctx.reader.call("overview", { localOnly: true })).agents.find(agent => agent.id === bot.ctx.agentId)?.earn.offers[0];
      return offer?.status === "live" && offer.listing;
    }, "the service to be on offer", 60_000);
    // An order is made in more than one step. The first exact look at this one falls between them.
    const { wallet } = bot.ctx, real = wallet.call.bind(wallet) as (method: string, params: object) => Promise<unknown>;
    let early = 0;
    const spy = vi.spyOn(wallet, "call").mockImplementation((async (method: string, params: { task?: string }) => {
      if (method === "work.quote" && early === 0) { early = 1; throw Object.assign(new Error("The text of this job could not be read."), { code: "NOT_ALLOWED" }); }
      if (method === "work.list" && params.task && early === 1) { early = 2; return { jobs: [], next: null, held: null, eligibility: { eligible: false, code: "unavailable", message: "The text of this job could not be read." } }; }
      return real(method, params);
    }) as never);
    try {
      await buyer.hire(listing, "A haiku about a pier in winter.");
      expect(await work("wait", { wait_seconds: 40 })).toMatchObject({ ok: true, data: { state: "yours", text: "A haiku about a pier in winter." } });
      expect(early).toBe(2);
    } finally { spy.mockRestore(); }
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 200_000);

  it("comes in when it wants a pull request, because the person put that on offer, and goes back with its deposit when the bot cannot do it", async () => {
    const { world, buyer, bot, work, once, states } = at = await scene({ modules: MODULES });
    await world.market.fundUsdc(buyer.main, 20);
    const offered = await bot.tool("market_sell", { action: "offer", name: "Typo fixer", summary: "I fix typos in your repository and open a pull request on GitHub.", price_usdc: "1.00", needs: ["A repository"], gives: ["A pull request"] });
    await bot.yes(offered.data.ask);
    const listing = await eventually(async () => {
      await work("wait", { wait_seconds: 3 });
      const offer = (await bot.ctx.reader.call("overview", { localOnly: true })).agents.find(agent => agent.id === bot.ctx.agentId)?.earn.offers[0];
      return offer?.status === "live" && offer.listing;
    }, "the service to be on offer", 60_000);
    const order = await buyer.hire(listing, "Fix the typo in README.md of https://github.com/example/harbour and open a pull request there.");
    const got = await eventually(async () => { const said = await work("wait", { wait_seconds: 20 }); return said.data?.state === "yours" && said; }, "the order", 60_000);
    expect(got.data.run_code).toContain(NOT_OUTSIDE);
    expect(await work("deliver", { text: "I fixed the typo." })).toMatchObject({ ok: false, error: "bad_input", message: "Nothing was sent. The job needs a pull request. Put its full https://github.com address into the text." });
    expect(await work("give_back", { reason: "It needs a login on GitHub." })).toMatchObject({ ok: true, data: { state: "given_back" }, text: expect.stringContaining("The deposit of 0.30 USDC came back.") });
    expect((await buyer.owner.call("jobs.get", { jobId: order.id })).job.status).toBe("waiting");
    expect(await work("wait", { wait_seconds: 3 })).toMatchObject({ ok: true, data: { state: "nothing" } });
    expect(states()).toEqual(["claimed", "given", "given_back"]);
    await once(["ClaimTaskWithJobSpec", 1], ["ReleaseClaim", 1], ["SubmitTaskResult", 0]);
  }, 200_000);
});
