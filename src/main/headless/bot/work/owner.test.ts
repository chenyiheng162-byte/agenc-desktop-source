/** What the owner decides about work, and what a buyer does with a delivery. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { Quote } from "../contract.js";
import { markRestored } from "../owner/testing/restored.js";
import { eventually, sampleLimits, worldMissing } from "../testing/world.js";
import { walletJob } from "./keeper.js";
import { scene, type Scene } from "./testing/scene.js";

let at: Scene | undefined;
afterEach(async () => { await at?.close(); at = undefined; }, 40_000);
const HOUR = 3_600_000;
const small = { work: { kinds: ["text" as const], jobs: 3, perJobCents: 50, totalCents: 60, minPayCents: 50 } };
const words = (answer: object) => (answer as { text?: string }).text ?? (answer as { message: string }).message;
const lines = (quote: Quote) => Object.fromEntries(quote.lines.map(line => [line.label, line.value]));
/** Something is under way in the bot's work. What comes now waits, in this order, until the answer is called. */
const line = async (bot: Scene["bot"]): Promise<() => void> => {
  let go!: () => void;
  await new Promise<void>(begun => { void bot.ctx.alone("work", () => new Promise<void>(end => { go = end; begun(); })); });
  return go;
};

describe.skipIf(worldMissing)("a job outside the limits", () => {
  it("asks the owner with the exact figures, and a yes takes exactly that job", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00", checks: ["Ten pages"] });
    expect((await eventually(async () => { const said = await work("next"); return said.data.left_out?.length === 1 && said; })).data.left_out[0].why)
      .toEqual(["Needs a deposit of 0.80 USDC. Your limit is 0.50 USDC per job."]);
    const asked = await work("take", { task: job.task });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(words(asked)).toMatch(/is outside the limits. Needs a deposit of 0.80 USDC. Your limit is 0.50 USDC per job. It waits for a yes on the AgenC screen until .*agenc-market owner --open/);
    const { quote } = await bot.ask("asks.quote", { id: asked.data.ask });
    expect(quote).toMatchObject({ heading: 'Take the job "Write a long story about a harbour"', paidBy: "bot", text: "Write a long story about a harbour.\n- Ten pages" });
    expect(lines(quote!)).toMatchObject({ Task: job.task, "Pays you": "7.60 USDC", Network: expect.stringMatching(/^0\.\d+ SOL for fees and for the job's record, not returned$/), Deposit: "0.80 USDC, comes back with the delivery or when the job is given back in its first hour" });
    expect(quote!.costs).toContainEqual({ asset: "USDC", units: "800000" });
    await once(["ClaimTaskWithJobSpec", 0]);
    expect(await bot.ask("asks.approve", { id: asked.data.ask, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done", outcome: "The bot has the job. The deposit comes back only with the delivery.", next: "Write to your bot now: Go on with the job." } });
    const got = await work("next", { wait_seconds: 10 });
    expect(got.data).toMatchObject({ state: "yours", title: "Write a long story about a harbour" });
    expect(await work("deliver", { job: got.data.job, text: "Once there was a harbour." })).toMatchObject({ data: { state: "sent" } });
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
    expect(await world.market.count("ClaimTaskWithJobSpec")).toBe(1);
    at.closed();
  }, 60_000);

  it("keeps the request while the bot does another job, and takes the job after that one", async () => {
    const { buyer, bot, work, once } = at = await scene({ limits: small });
    const large = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const asked = await eventually(async () => { const said = await work("take", { task: large.task }); return said.data?.state === "asked" && said; });
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.data?.state === "yours" && said; }, "the small job", 45_000);
    await expect(bot.ask("asks.quote", { id: asked.data.ask })).rejects.toMatchObject({ error: "busy", message: "The bot has another job in hand. Look at this again when that one is handed in." });
    expect(bot.ctx.asks.get(asked.data.ask)!.state).toBe("open");
    await work("deliver", { job: got.data.job, text: "The tern." });
    expect(await bot.yes(asked.data.ask)).toMatchObject({ ask: { state: "done" } });
    await once(["ClaimTaskWithJobSpec", 2]);
  }, 90_000);

  it("sends nothing after a no, and does not ask again for the same", async () => {
    const { buyer, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const asked = await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; });
    await bot.no(asked.data.ask);
    expect(await work("take", { task: job.task })).toMatchObject({ ok: false, error: "declined" });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 60_000);

  it("S: sends nothing after silence, and nothing on figures from before a sleep", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00", days: 1 });
    const asked = await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; });
    const { quote } = await bot.ask("asks.quote", { id: asked.data.ask });
    await at.sleep(3 * HOUR);
    const late = await bot.ask("asks.approve", { id: asked.data.ask, quoteId: quote!.quoteId, secret: home.secret });
    expect(late).toMatchObject({ changed: true, ask: { state: "open" } });
    await once(["ClaimTaskWithJobSpec", 0]);
    await at.sleep(22 * HOUR);
    await eventually(() => bot.ctx.asks.get(asked.data.ask)!.state !== "open", "the end of the request");
    expect(bot.ctx.asks.get(asked.data.ask)).toMatchObject({ state: "expired" });
    expect(await world.market.count("ClaimTaskWithJobSpec")).toBe(0);
  }, 60_000);

  it("L: finds out about a yes whose answer was lost, and takes the job once", async () => {
    const { world, buyer, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const asked = await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; });
    await world.market.loseAnswers(1);
    await bot.yes(asked.data.ask);
    await eventually(() => bot.ctx.asks.get(asked.data.ask)!.state === "done", "the outcome", 30_000);
    expect((await work("next", { wait_seconds: 20 })).data.state).toBe("yours");
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 60_000);

  it("K: finds out about a yes in whose middle everything was killed, and takes the job once", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const asked = await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; });
    const yes = bot.yes(asked.data.ask).catch((error: Error) => error);
    await eventually(() => world.market.count("ClaimTaskWithJobSpec", "bot"), "the claim");
    await world.killWallet(home.paths);
    await yes;
    await at.restart();
    await eventually(() => at!.bot.ctx.asks.get(asked.data.ask)!.state === "done", "the outcome", 30_000);
    const got = await eventually(async () => { const said = await at!.work("next", { wait_seconds: 10 }); return said.ok && said.data.state === "yours" && said; }, "the job", 45_000);
    expect(await at.work("deliver", { job: got.data.job, text: "Once there was a harbour." })).toMatchObject({ data: { state: "sent" } });
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
    at.closed();
  }, 90_000);

  it("T: says that somebody else has the job now", async () => {
    const { world, buyer, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const asked = await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; });
    const rival = await world.party("rival", { sol: 1, usdc: 5 }, { executor: [process.execPath, "-e", "setTimeout(()=>{},60000)", "{prompt}"] });
    await rival.owner.call("work.choose", { agentId: rival.agentId, manual: true });
    const funding = await rival.owner.call("work.quoteManual", { agentId: rival.agentId });
    await rival.owner.call("work.startManual", { agentId: rival.agentId, fundingQuoteId: funding.quoteId });
    const quote = await eventually(() => rival.owner.call("work.quote", { agentId: rival.agentId, task: job.task!, action: "claim" }), "the rival's quote");
    await rival.owner.call("work.decide", { id: quote.id, approve: true });
    const shown = await eventually(async () => { const seen = await bot.ask("asks.quote", { id: asked.data.ask }); return seen.ask.state === "gone" && seen; });
    expect(shown.ask.outcome).toContain("Someone else took it.");
    expect(await work("take", { task: job.task })).toMatchObject({ ok: false, error: "taken" });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 90_000);

  it("asks before giving a job back would cost the deposit, and the bot can still deliver", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene();
    const before = await world.market.usdc(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await at.sleep(2 * HOUR);
    const asked = await work("give_back", { job: got.data.job, reason: "I know no birds." });
    expect(asked.data.state).toBe("asked");
    expect(words(asked)).toContain("The first hour is over, so the deposit of 0.30 USDC would go to the buyer.");
    const { quote } = await bot.ask("asks.quote", { id: asked.data.ask });
    expect(quote).toMatchObject({ warning: "The deposit of 0.30 USDC goes to the buyer. It comes back only with a delivery." });
    await once(["ReleaseClaim", 0]);
    // The bot thinks again. The delivery brings the deposit back, and the request is over.
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    expect(await world.market.usdc(home.config.bot)).toBe(before);
    expect(bot.ctx.asks.get(asked.data.ask)!.state).toBe("gone");
  }, 60_000);

  it("keeps the job after a no to giving it back, and hands it out again", async () => {
    const { buyer, bot, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await at.sleep(2 * HOUR);
    const asked = await work("give_back", { job: got.data.job });
    expect(await work("next")).toMatchObject({ ok: true, data: { state: "asked", ask: asked.data.ask } });
    await bot.no(asked.data.ask);
    expect((await work("next")).data).toMatchObject({ state: "yours", job: got.data.job });
    await once(["ReleaseClaim", 0]);
  }, 60_000);

  it("does not give a job back, and does not say so, when the bot handed it in while the yes waited for its turn", async () => {
    const { buyer, home, bot, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await at.sleep(2 * HOUR);
    const { ask: id } = (await work("give_back", { job: got.data.job, reason: "I know no birds." })).data;
    const { quote } = await bot.ask("asks.quote", { id });
    const go = await line(bot);
    const sent = work("deliver", { job: got.data.job, text: "The tern." });
    const yes = bot.ask("asks.approve", { id, quoteId: quote!.quoteId, secret: home.secret });
    await eventually(() => bot.ctx.asks.get(id)!.state === "approved", "the yes");
    go();
    expect(await sent).toMatchObject({ data: { state: "sent" } });
    expect(await yes).toMatchObject({ ask: { state: "gone", outcome: "This job is not in hand any more. Nothing was sent." } });
    await once(["SubmitTaskResult", 1], ["ReleaseClaim", 0]);
    expect(at.states()).toEqual(["claimed", "given", "delivered"]);
    at.closed();
  }, 60_000);

  it("takes a job once when the bot and the owner's yes ask for it at the same moment, and it stays with that bot", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene({ limits: small });
    const job = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const { ask: id } = (await eventually(async () => { const said = await work("take", { task: job.task }); return said.data?.state === "asked" && said; })).data;
    const { quote } = await bot.ask("asks.quote", { id });
    // The owner raises the limits, and says yes to the one job too.
    await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    const go = await line(bot);
    const taken = work("take", { task: job.task });
    const yes = bot.ask("asks.approve", { id, quoteId: quote!.quoteId, secret: home.secret });
    await eventually(() => bot.ctx.asks.get(id)!.state === "approved", "the yes");
    go();
    expect(await yes).toMatchObject({ ask: { state: "done", outcome: "The bot has the job. The deposit comes back only with the delivery." } });
    expect(await taken).toMatchObject({ data: { state: "yours" } });
    // Another conversation does not get the job that this one works on.
    expect(await work("next", {}, "chat-2")).toMatchObject({ ok: false, error: "busy" });
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 60_000);

  it("keeps the request when the bot took another job while the yes waited for its turn", async () => {
    const { buyer, home, bot, work, once } = at = await scene({ limits: small });
    const large = await buyer.post({ request: "Write a long story about a harbour.", usdc: "8.00" });
    const { ask: id } = (await eventually(async () => { const said = await work("take", { task: large.task }); return said.data?.state === "asked" && said; })).data;
    const other = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const { quote } = await bot.ask("asks.quote", { id });
    const go = await line(bot);
    const taken = work("take", { task: other.task });
    const yes = bot.ask("asks.approve", { id, quoteId: quote!.quoteId, secret: home.secret });
    await eventually(() => bot.ctx.asks.get(id)!.state === "approved", "the yes");
    go();
    await expect(yes).rejects.toMatchObject({ error: "busy", message: "The bot has another job in hand. Look at this again when that one is handed in." });
    expect(bot.ctx.asks.get(id)!.state).toBe("open");
    await work("deliver", { job: (await taken).data.job, text: "The tern." });
    expect(await bot.yes(id)).toMatchObject({ ask: { state: "done" } });
    await once(["ClaimTaskWithJobSpec", 2]);
  }, 60_000);

  it("gives a job back at the price the owner said yes to", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene();
    const before = await world.market.usdc(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await at.sleep(2 * HOUR);
    const asked = await work("give_back", { job: got.data.job });
    expect(await bot.yes(asked.data.ask)).toMatchObject({ ask: { state: "done", outcome: "Given back. The deposit of 0.30 USDC went to the buyer." } });
    expect(await world.market.usdc(home.config.bot)).toBe(before - 300_000n);
    await once(["ReleaseClaim", 1]);
    expect((await work("next")).data.state).toBe("nothing");
  }, 60_000);
});

describe.skipIf(worldMissing)("after a restore", () => {
  it("asks once whether the bot may work here again, and works after that yes", async () => {
    const { world, buyer, home } = at = await scene();
    await at.bot.stop();
    // What a restore leaves in the wallet's records (agenc-protocol, business-backup.ts pauseRestoredBusiness).
    const file = join(home.paths.wallet, "practice", "state.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    const agent = state.agents[home.config.agentId];
    agent.earn.enabled = false;
    delete agent.standing;
    state.businessRecovery = { restoredAt: world.now(), requiresConsent: true, sellers: [home.config.agentId] };
    writeFileSync(file, JSON.stringify(state));
    await at.restart();
    await at.bot.ask("limits.set", { limits: { ...sampleLimits(world.now()) }, secret: home.secret });
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const asked = await at.work("next");
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    const { quote } = await at.bot.ask("asks.quote", { id: asked.data.ask });
    expect(quote).toMatchObject({ heading: "Let your bot work on this computer again", total: "nothing", costs: [], paidBy: "nobody" });
    expect(quote!.warning).toMatch(/^Before you say yes: the old computer must be gone\./);
    expect(await at.bot.ask("asks.approve", { id: asked.data.ask, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done", outcome: "Your bot works on this computer again.", next: "Write to your bot now: Find a job." } });
    expect((await eventually(async () => { const said = await at!.work("next", { wait_seconds: 20 }); return said.ok && said.data.state === "yours" && said; }, "a job", 60_000)).data.title).toBe("Name one bird of the coast");
    // The registration of before is still there. It was not paid a second time.
    await at.once(["RegisterAgent", 1], ["ClaimTaskWithJobSpec", 1]);
  }, 120_000);

  it("says that the bot may work here again when the network goes away right after that yes, and goes on later", async () => {
    const { world, buyer, home } = at = await scene();
    await at.bot.stop();
    const restoredAt = world.now();
    markRestored(home, restoredAt);
    await at.restart();
    const { bot } = at, { reader } = bot.ctx, call = reader.call.bind(reader) as (method: string, params: unknown) => Promise<unknown>;
    await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    const asked = await at.work("next");
    const { quote } = await bot.ask("asks.quote", { id: asked.data.ask });
    const away = vi.spyOn(reader, "call").mockImplementation(((method: string, params: unknown) =>
      method === "work.quoteManual" ? Promise.reject(new WalletClientError("INTERNAL", "Something went wrong inside the wallet.")) : call(method, params)) as typeof reader.call);
    expect(await bot.ask("asks.approve", { id: asked.data.ask, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done",
      outcome: "Your bot may work on this computer again.", next: "Write to your bot now: Find a job. It then asks you for its registration." } });
    expect(await reader.call("business.status", {})).toMatchObject({ requiresConsent: false });
    away.mockRestore();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const more = await at.work("next");
    if (more.data.ask) expect(await bot.yes(more.data.ask)).toMatchObject({ ask: { kind: "register", state: "done" } });
    expect((await eventually(async () => { const said = await at!.work("next", { wait_seconds: 20 }); return said.ok && said.data.state === "yours" && said; }, "a job", 60_000)).data.title).toBe("Name one bird of the coast");
    await at.once(["RegisterAgent", 1], ["ClaimTaskWithJobSpec", 1]);
  }, 120_000);
});

describe.skipIf(worldMissing)("what the buyer does with a delivery", () => {
  /** One delivery the buyer looks at. */
  async function delivered(hours = 24) {
    at = await scene({ hours });
    const job = await at.buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await at.work("next", { wait_seconds: 20 });
    await at.work("deliver", { job: got.data.job, text: "The tern." });
    return { ...at, job, name: got.data.job as string };
  }

  it("two early replies cannot submit the second as a revision before either has read the request", async () => {
    const { buyer, job, name, work, once, bot } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    const release = await line(bot);
    const queue = vi.spyOn(bot.ctx, "alone");
    const attempt = (text: string) => work("deliver", { job: name, text });
    const first = attempt("The tern.");
    const second = attempt("A common tern.");
    try {
      await eventually(() => queue.mock.calls.filter(([key]) => key === "work").length >= 2, "both deliveries waiting");
    } finally { queue.mockRestore(); release(); }
    const [a, b] = await Promise.all([first, second]);
    await once(["SubmitTaskResult", 1]);
    expect(words(a)).toMatch(/^Nothing was sent/);
    expect(words(b)).toMatch(/^Nothing was sent/);
    expect(words(await attempt("A common tern, Sterna hirundo."))).toMatch(/^Handed in: /);
    await once(["SubmitTaskResult", 2]);
  }, 90_000);

  it("a correction read by another chat is still unread by a late delivery from the first", async () => {
    const { buyer, job, name, work, once } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    const revised = await work("read", { job: name }, "revision-chat");
    expect(revised.data).toMatchObject({ state: "yours", job: name, round: 1 });
    const old = await work("deliver", { job: name, text: "A common tern." });
    await once(["SubmitTaskResult", 1]);
    expect(words(old)).toMatch(/^Nothing was sent/);
    expect(words(await work("deliver", { job: name, text: "A common tern, Sterna hirundo." }, "revision-chat"))).toMatch(/^Handed in: /);
    await once(["SubmitTaskResult", 2]);
  }, 90_000);

  it("does not keep another chat's late text as a dispute reason after the buyer turns it down", async () => {
    const { buyer, job, name, work, once } = await delivered();
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await at!.sleep(130_000);
    const review = await work("read", { job: name }, "review-chat");
    expect(review.data).toMatchObject({ state: "turned down" });
    const old = await work("deliver", { job: name, text: "A common tern." });
    const plea = () => JSON.parse(readFileSync(join(at!.home.paths.home, "state", "work.json"), "utf8")).jobs[0].plea;
    expect(plea()).toBeNull();
    expect(words(old)).toMatch(/^Nothing was sent/);
    await work("deliver", { job: name, text: "A tern is a sea bird." }, "review-chat");
    expect(plea()).toBe("A tern is a sea bird.");
    await once(["SubmitTaskResult", 1]);
  }, 90_000);

  it.each(["reject", "change"] as const)("a late original send respects the other chat after a %s decision", async decision => {
    const { world, buyer, work, once, home, bot } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const name = (await work("next", { wait_seconds: 20 })).data.job as string;
    const saved = () => JSON.parse(readFileSync(join(home.paths.home, "state", "work.json"), "utf8")).jobs[0];
    const start = bot.ctx.alone.bind(bot.ctx);
    const decisionReady = () => {
      const row = saved();
      return row?.givenAt === null && (decision === "reject" ? row.step === "turned_down" : row.step === "held" && row.round > 0);
    };
    let waiting = false, go!: () => void;
    const resume = new Promise<void>(resolve => { go = resolve; });
    // Another conversation reviews this result before the original send gets its turn again.
    const queue = vi.spyOn(bot.ctx, "alone").mockImplementation(async <T>(key: string, run: () => Promise<T>) => {
      if (!waiting && key === "work" && decisionReady()) {
        waiting = true;
        await resume;
      }
      return start(key, run);
    });
    await world.market.cutOnSend();
    const sending = work("deliver", { job: name, text: "The tern." });
    try {
      await eventually(async () => await world.market.count("SubmitTaskResult", "bot") === 1, "the submitted work");
      await buyer.decide(job.id, decision, decision === "reject" ? "I wanted a sea bird." : "Please add its Latin name.");
      await world.market.cut(false);
      await eventually(() => waiting, "the send waiting to report the decision");
      const review = await work("read", { job: name }, "review-chat");
      if (decision === "reject") {
        expect(review.data).toMatchObject({ state: "turned down" });
        await work("deliver", { job: name, text: "A tern is a sea bird." }, "review-chat");
        expect(saved().plea).toBe("A tern is a sea bird.");
      } else {
        expect(review.data).toMatchObject({ state: "yours", round: 1 });
      }
    } finally { queue.mockRestore(); go(); }
    const original = await sending;
    expect(saved().session).toBe("review-chat");
    if (decision === "reject") expect(saved().plea).toBe("A tern is a sea bird.");
    expect(words(original)).toMatch(/^Handed in: /);
    expect(words(original)).not.toMatch(/network did not take it|has not confirmed it/);
    await once(["SubmitTaskResult", 1]);
  }, 90_000);

  it("says that the buyer turned it down already, when that came while the work was still on its way", async () => {
    const { world, buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const name = (await work("next", { wait_seconds: 20 })).data.job as string;
    // The network took the work, its answer was lost, and the buyer decided while this computer had no network.
    await world.market.cutOnSend();
    const sending = work("deliver", { job: name, text: "The tern." });
    await eventually(async () => await world.market.count("SubmitTaskResult", "bot") === 1, "the work on the network");
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await world.market.cut(false);
    const answer = await sending;
    expect(words(answer)).toMatch(/^Handed in: "Name one bird of the coast"\. The buyer turned down "Name one bird of the coast"\. /);
    expect(words(answer)).not.toMatch(/network did not take it|has not confirmed it/);
    expect(answer.data).toMatchObject({ job: name, state: "turned down", reason: "I wanted a sea bird." });
    // It is known to this conversation now, so its words are for the reviewers.
    expect(words(await work("deliver", { job: name, text: "A tern is a sea bird." }))).toMatch(/^Kept for the reviewers\. /);
    await once(["SubmitTaskResult", 1]);
  }, 90_000);

  it("says that the work was handed in, and then what the buyer wants, when the computer slept in the middle of the send", async () => {
    const { world, buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const name = (await work("next", { wait_seconds: 20 })).data.job as string;
    await world.market.cutOnSend();
    const sending = work("deliver", { job: name, text: "The tern." });
    await eventually(async () => await world.market.count("SubmitTaskResult", "bot") === 1, "the work on the network");
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at.sleep(130_000);
    await world.market.cut(false);
    const answer = words(await sending);
    expect(answer).toMatch(/^Handed in: "Name one bird of the coast"\. /);
    expect(answer).not.toMatch(/network did not take it|has not confirmed it/);
    await at.sleep(130_000);
    expect((await work("read", { job: name })).data).toMatchObject({ state: "yours", round: 1, changes: "Please add its Latin name." });
    // Nothing went out by itself meanwhile. The changed text goes out once.
    await once(["SubmitTaskResult", 1]);
    expect(words(await work("deliver", { job: name, text: "The tern, Sterna hirundo." }))).toMatch(/^Handed in: /);
    await once(["SubmitTaskResult", 2]);
    expect((await buyer.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe("The tern, Sterna hirundo.");
  }, 90_000);

  it("does not call a changed delivery handed in while the network refuses it, and sends that one text once afterwards", async () => {
    const { world, buyer, bot, job, name, work, once } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    expect((await work("read", { job: name })).data).toMatchObject({ state: "yours", round: 1 });
    await world.market.cut(true);
    const held = await work("deliver", { job: name, text: "The tern, Sterna hirundo." });
    expect(words(held)).not.toMatch(/Handed in|was handed in/);
    expect(held.data).toMatchObject({ state: "sending" });
    await once(["SubmitTaskResult", 1]);
    await world.market.cut(false);
    // The send after that is lost on the way once more. The next one goes through, and it is the changed text.
    await world.market.dropSends(1);
    await eventually(async () => { await bot.background.tick(); return await world.market.count("SubmitTaskResult", "bot") === 2; }, "the changed work on the network", 60_000);
    await eventually(async () => (await buyer.job(job.id)).status === "delivered", "the delivery at the buyer");
    expect((await buyer.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe("The tern, Sterna hirundo.");
    expect(words(await work("deliver", { job: name, text: "The tern, Sterna hirundo." }))).toMatch(/was handed in before, so nothing was sent now\./);
    await once(["SubmitTaskResult", 2]);
  }, 120_000);

  it("hands the job to the bot again when the buyer wants changes, with the buyer's words, also after a restart", async () => {
    const { buyer, job, name, work, once, notice } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    // The wallet service leaves two minutes between a delivery and believing that it came back.
    await at!.sleep(130_000);
    expect(await notice("attention")).toBe(`The buyer wants changes to "Name one bird of the coast". The job is in hand again. To go on with it, call market_work with action read and job ${name}.`);
    const step = async () => (await at!.bot.ask("status")).jobs[0];
    expect(await step()).toMatchObject({ job: name, atWork: false, next: `call market_work with action read and job ${name}` });
    await at!.restart();
    const again = await work("read", { job: name });
    // Whoever asks now leaves it to the conversation that has it.
    expect(await step()).toMatchObject({ job: name, atWork: true, next: "a conversation is at work on it" });
    expect(again.data).toMatchObject({ state: "yours", job: name, round: 1, changes: "Please add its Latin name." });
    expect(await work("deliver", { job: name, text: "The tern, Sterna hirundo." })).toMatchObject({ data: { state: "sent" } });
    expect((await buyer.approve(job.id)).status).toBe("paid");
    await notice("paid");
    // The answer to a delivery can get lost. Whoever hands it in once more hears that it is paid.
    const paid = await work("deliver", { job: name, text: "The tern, Sterna hirundo." });
    expect(paid.data).toMatchObject({ state: "sent" });
    expect(words(paid)).toMatch(/^"Name one bird of the coast" was handed in before, so nothing was sent now\. The buyer paid for it\.$/);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 2]);
    expect(at!.states()).toEqual(["claimed", "given", "delivered", "changes", "given", "delivered"]);
    at!.closed();
  }, 90_000);

  it("asks for the buyer's words once more when they could not be read with the change itself", async () => {
    const { buyer, bot, job, name, work } = await delivered();
    const { wallet } = bot.ctx, call = wallet.call.bind(wallet) as (...given: unknown[]) => Promise<unknown>;
    const away = vi.spyOn(wallet, "call").mockImplementation(((...given: unknown[]) => given[0] === "jobs.reviewRecord"
      ? Promise.reject(new WalletClientError("NETWORK", "The network could not be reached.")) : call(...given)) as typeof wallet.call);
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    const without = await work("read", { job: name });
    expect(words(without)).toMatch(/^The buyer wants changes to "Name one bird of the coast"\. Their words could not be read just now\. Call market_work with action read once more before you change anything\. /);
    expect(without.data).not.toHaveProperty("changes");
    away.mockRestore();
    const read = await work("read", { job: name });
    expect(words(read)).toContain(" data.changes says what. ");
    expect(read.data.changes).toBe("Please add its Latin name.");
    expect(readFileSync(join(read.data.folder, "JOB.md"), "utf8")).toContain("Please add its Latin name.");
  }, 120_000);

  it("gives a job back only with a yes once its work was delivered, and takes a better delivery until then", async () => {
    const { buyer, bot, job, name, work, once } = await delivered();
    await buyer.decide(job.id, "change", "We need it no more. Please give the job back.");
    await at!.sleep(130_000);
    const wanted = await work("read", { job: name });
    const asked = await work("give_back", { job: name, reason: "The buyer needs it no more." });
    expect(asked.data).toMatchObject({ state: "asked", job: name });
    expect(words(asked)).toMatch(/^The buyer keeps the work that was handed in before and would get the whole price back\. /);
    const { quote } = await bot.ask("asks.quote", { id: asked.data.ask });
    expect(quote).toMatchObject({ warning: "The buyer keeps the work that was handed in before and gets the whole price back. Your bot does not get its 0.95 USDC." });
    expect(words(wanted)).toContain("The buyer keeps the work you handed in before and gets the whole price back when this job is given back. So action give_back asks the person first.");
    expect(words(wanted)).not.toContain("give it back at once");
    // Without an answer nothing is given back, whoever looks.
    for (let i = 0; i < 3; i++) await bot.background.tick();
    expect(words(await work("next"))).toMatch(/^Whether "Name one bird of the coast" is given back is for the person to decide\. You can still do it: read and deliver work\./);
    await once(["ReleaseClaim", 0]);
    expect(await work("deliver", { job: name, text: "The tern, Sterna hirundo." })).toMatchObject({ data: { state: "sent" } });
    expect(bot.ctx.asks.get(asked.data.ask)!.state).toBe("gone");
    // A no keeps the job, a yes gives it back.
    await buyer.decide(job.id, "change", "And its size.");
    await at!.sleep(130_000);
    await work("read", { job: name });
    const again = await work("give_back", { job: name, reason: "I do not know its size." });
    expect(await bot.yes(again.data.ask)).toMatchObject({ ask: { state: "done", outcome: "Given back." } });
    await once(["ReleaseClaim", 1], ["SubmitTaskResult", 2]);
  }, 120_000);

  it("reads a wish for changes the moment the person tells of it, and sends no text that was written before", async () => {
    const { buyer, job, name, work, once } = await delivered();
    // The wallet service looks at a job that is with its buyer when it is asked for it, at most every ten seconds.
    const later = async (action: string, more = {}) => { await at!.sleep(11_000); return work(action, { job: name, ...more }); };
    const yet = "No answer from the buyer is known yet. When the person knows of a wish for changes already, tell them to write again in two minutes.";
    expect(words(await later("read"))).toContain(yet);
    const early = words(await later("deliver", { text: "The tern, Sterna hirundo." }));
    expect(early).toMatch(/^"Name one bird of the coast" was handed in before, so nothing was sent now\. /);
    expect(early).toContain(yet);
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    const back = await later("deliver", { text: "The tern." });
    expect(words(back)).toMatch(/^Nothing was sent\. The buyer wants changes to "Name one bird of the coast"\. /);
    expect(back.data).toMatchObject({ state: "yours", job: name, round: 1, changes: "Please add its Latin name." });
    await once(["SubmitTaskResult", 1]);
    expect(words(await work("deliver", { job: name, text: "The tern, Sterna hirundo." }))).toMatch(/^Handed in: /);
    await buyer.decide(job.id, "change", "And its size.");
    expect((await later("read")).data).toMatchObject({ state: "yours", job: name, round: 2, changes: "And its size." });
    expect(words(await work("deliver", { job: name, text: "The tern, Sterna hirundo, 34 cm." }))).toMatch(/^Handed in: /);
    // Turned down meanwhile: a text that was meant as the next work is no word to the reviewers.
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    const down = await later("deliver", { text: "The tern, Sterna hirundo, 35 cm." });
    expect(words(down)).toMatch(/^Nothing was sent\. The buyer turned down "Name one bird of the coast"\. /);
    expect(down.data).toMatchObject({ state: "turned down", reason: "I wanted a sea bird." });
    await once(["SubmitTaskResult", 3]);
  }, 90_000);

  it("sends no text that was written before the buyer's answer when the background read that answer first", async () => {
    const { buyer, bot, job, name, work, once, notice } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    // Told to another conversation. The one that writes has not asked since.
    expect(await notice("attention")).toMatch(/^The buyer wants changes to /);
    const back = await work("deliver", { job: name, text: "The tern." });
    expect(words(back)).toMatch(/^Nothing was sent\. The buyer wants changes to "Name one bird of the coast"\. /);
    expect(back.data).toMatchObject({ state: "yours", job: name, round: 1, changes: "Please add its Latin name." });
    await once(["SubmitTaskResult", 1]);
    expect(words(await work("deliver", { job: name, text: "The tern, Sterna hirundo." }))).toMatch(/^Handed in: /);
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    expect(await notice("turned_down")).toMatch(/^The buyer turned down the work for /);
    const down = await work("deliver", { job: name, text: "The tern, Sterna hirundo, 35 cm." });
    expect(words(down)).toMatch(/^Nothing was sent\. The buyer turned down "Name one bird of the coast"\. /);
    expect(down.data).toMatchObject({ state: "turned down", reason: "I wanted a sea bird." });
    const plea = () => bot.ctx.asks.find("dispute", job.task!) && JSON.parse(readFileSync(join(at!.home.paths.home, "state", "work.json"), "utf8")).jobs[0].plea;
    expect(plea()).toBeNull();
    // From here on it knows, so its words are for the reviewers.
    expect(words(await work("deliver", { job: name, text: "A tern is a sea bird." }))).toMatch(/^Kept for the reviewers\. /);
    expect(plea()).toBe("A tern is a sea bird.");
    await once(["SubmitTaskResult", 2]);
  }, 90_000);

  it("asks the owner by itself about a turn-down, and a yes disputes it with the bond", async () => {
    const { world, buyer, home, bot, job, name, work, once, notice } = await delivered();
    const before = await world.market.usdc(home.config.bot);
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    expect(await notice("turned_down")).toMatch(/^The buyer turned down the work for "Name one bird of the coast". Until .* it can be disputed. Without a dispute the buyer gets the money back.$/);
    const seen = await work("read", { job: name });
    expect(seen.data).toMatchObject({ state: "turned down", reason: "I wanted a sea bird." });
    expect(await work("deliver", { job: name, text: "A tern is a sea bird." })).toMatchObject({ ok: true });
    // More than the wallet service takes to them. The words from before stay.
    expect(await work("deliver", { job: name, text: "tern ".repeat(401) })).toMatchObject({ ok: false, error: "bad_input", message: "Keep it to 2,000 characters. The reviewers read all of it." });
    const ask = bot.ctx.asks.find("dispute", job.task!)!;
    const { quote } = await bot.ask("asks.quote", { id: ask.id });
    expect(quote).toMatchObject({ paidBy: "bot", text: "A tern is a sea bird." });
    expect(lines(quote!)).toMatchObject({ "The buyer wrote": "I wanted a sea bird.", "The job pays you": "0.95 USDC", Bond: "0.60 USDC", "Kept by the network": expect.stringMatching(/^0\.\d+ SOL, comes back when the dispute is over$/) });
    await once(["DisputeRejectedTask", 0]);
    expect(await bot.ask("asks.approve", { id: ask.id, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done" } });
    expect(await world.market.usdc(home.config.bot)).toBe(before - 600_000n);
    // Said as what it is now, at once, with the bond that is out. Nothing can be added or taken back.
    expect((await bot.ctx.status()).jobs[0]!.state).toMatch(/^disputed, the reviewers decide/);
    const disputed = await eventually(async () => { const now = await bot.ctx.status(); return / until /.test(now.jobs[0]?.state ?? "") && now; }, "the end of the dispute in the status", 30_000);
    expect(disputed).toMatchObject({ deposits: [{ asset: "USDC", units: "600000" }], jobs: [{ state: expect.stringMatching(/^disputed, the reviewers decide until /), busy: false }] });
    for (const action of ["read", "give_back"]) expect(words(await work(action, { job: name }))).toMatch(/^"Name one bird of the coast" is disputed, the reviewers decide until /);
    await world.market.ruleOnTurnedDown({ task: job.task!, payProvider: true });
    // A job that is on hold is looked at every quarter of an hour.
    await at!.sleep(16 * 60_000);
    await notice("paid");
    expect(await world.market.usdc(home.config.bot)).toBe(before + 950_000n);
  }, 90_000);

  it("tells the reviewers exactly the words that stood on the page, whatever the bot writes after it", async () => {
    const { buyer, home, bot, job, name, work, notice } = await delivered();
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    await work("read", { job: name });
    await work("deliver", { job: name, text: "A tern is a sea bird." });
    const ask = bot.ctx.asks.find("dispute", job.task!)!;
    const { quote } = await bot.ask("asks.quote", { id: ask.id });
    expect(quote!.text).toBe("A tern is a sea bird.");
    expect(await work("deliver", { job: name, text: "Something else entirely." })).toMatchObject({ ok: true });
    expect(await bot.ask("asks.approve", { id: ask.id, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ ask: { state: "done" } });
    const { entries } = await bot.ctx.reader.call("jobs.reviewRecord", { jobId: walletJob(bot.ctx, job.task!) });
    expect(entries.filter(entry => entry.action === "dispute").map(entry => entry.note)).toEqual(["A tern is a sea bird."]);
  }, 90_000);

  it("shows a dispute again, and sends nothing, when its terms are others than the ones on the page", async () => {
    const { world, buyer, home, bot, job, name, work, once, notice } = await delivered();
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    await work("read", { job: name });
    const ask = bot.ctx.asks.find("dispute", job.task!)!;
    const { quote } = await bot.ask("asks.quote", { id: ask.id });
    const before = await world.market.usdc(home.config.bot), { reader } = bot.ctx, call = reader.call.bind(reader) as (method: string, params: unknown) => Promise<unknown>;
    // What the wallet service answers once the costs have changed.
    const spy = vi.spyOn(reader, "call").mockImplementation((async (method: string, params: unknown) => {
      const answer = await call(method, params) as { draft: { quoteId: string } };
      return method === "jobs.draftReview" ? { draft: { ...answer.draft, quoteId: "another" } } : answer;
    }) as typeof reader.call);
    try {
      expect(await bot.ask("asks.approve", { id: ask.id, quoteId: quote!.quoteId, secret: home.secret })).toMatchObject({ changed: true, ask: { state: "open" }, quote: { quoteId: quote!.quoteId } });
    } finally { spy.mockRestore(); }
    await once(["DisputeRejectedTask", 0]);
    expect(await world.market.usdc(home.config.bot)).toBe(before);
  }, 90_000);

  it("K and L: a changed delivery and a dispute go out once, although their answers were lost", async () => {
    const { world, buyer, home, job, name, work, once, notice } = await delivered();
    await buyer.decide(job.id, "change", "Please add its Latin name.");
    await at!.sleep(130_000);
    await notice("attention");
    await work("next");
    await world.market.loseAnswers(1);
    await work("deliver", { job: name, text: "The tern, Sterna hirundo." });
    await eventually(() => at!.states().filter(state => state === "delivered").length === 2, "the second delivery", 30_000);
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    const ask = at!.bot.ctx.asks.find("dispute", job.task!)!;
    const before = await world.market.usdc(home.config.bot);
    const yes = at!.bot.yes(ask.id).catch((error: Error) => error);
    await eventually(async () => await world.market.usdc(home.config.bot) < before, "the bond", 30_000);
    await world.killWallet(home.paths);
    await yes;
    await at!.restart();
    // Its end and what the status says of the job come in one moment.
    const { asks } = at!.bot.ctx, state = await new Promise<string>(resolve => {
      const look = setInterval(() => { if (asks.get(ask.id)!.state !== "done") return; clearInterval(look); void at!.bot.ctx.status().then(now => resolve(now.jobs[0]?.state ?? "")); }, 5);
    });
    expect(state).toMatch(/^disputed, the reviewers decide/);
    expect(await world.market.usdc(home.config.bot)).toBe(before - 600_000n);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 2]);
  }, 120_000);

  it("S: lets a turn-down stand without an answer, and the job ends", async () => {
    const { buyer, bot, job, name, work, notice } = await delivered(96);
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    const ask = bot.ctx.asks.find("dispute", job.task!)!;
    await at!.sleep(73 * HOUR);
    await eventually(async () => (await work("list")).data.over.some((row: { job: string }) => row.job === name), "the end of the job", 40_000);
    expect(bot.ctx.asks.get(ask.id)!.state).toMatch(/expired|gone/);
    expect((await work("next")).ok).toBe(true);
  }, 90_000);

  it("accepts a turn-down when the bot says the buyer is right and the owner agrees", async () => {
    const { buyer, bot, job, name, work, notice } = await delivered();
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    const asked = await work("give_back", { job: name, reason: "The buyer is right." });
    expect(asked.data.state).toBe("asked");
    // For a moment after the step the wallet service lists the job as delivered. On a slow computer that can take a while.
    const { wallet } = bot.ctx, call = wallet.call.bind(wallet) as (method: string, ...rest: unknown[]) => Promise<{ jobs: JobView[] }>;
    let lists = 0;
    wallet.call = (async (method: string, ...rest: unknown[]) => {
      const said = await call(method, ...rest);
      return method === "jobs.list" ? (lists += 1, { ...said, jobs: said.jobs.map(row => row.task === job.task && row.status !== "in_review" ? { ...row, status: "delivered" } : row) }) : said;
    }) as typeof wallet.call;
    expect(await bot.yes(asked.data.ask)).toMatchObject({ ask: { state: "done" } });
    // Nobody is asked about it any more in that very moment, and nothing says the opposite of the yes.
    expect((await bot.ctx.status()).jobs).toEqual([]);
    await bot.ctx.news();
    // The list looks anew, and gets that old word.
    expect((await work("list")).data.over.some((row: { job: string }) => row.job === name)).toBe(true);
    expect(lists).toBeGreaterThan(0);
    expect((await bot.ctx.status()).jobs).toEqual([]);
    expect(await buyer.job(job.id)).toMatchObject({ status: "refunded" });
  }, 90_000);

  it("asks nobody when the marketplace cannot end a turn-down early, and says when the money goes back by itself", async () => {
    const { buyer, bot, job, name, work, notice } = await delivered();
    await buyer.decide(job.id, "reject", "I wanted a sea bird.");
    await notice("turned_down");
    // What the wallet service answers while the program on the marketplace does not have this step.
    const { reader } = bot.ctx, call = reader.call.bind(reader) as (method: string, params: unknown) => Promise<unknown>;
    vi.spyOn(reader, "call").mockImplementation(((method: string, params: unknown) => method === "jobs.turnDownQuote" ? Promise.resolve(null) : call(method, params)) as typeof reader.call);
    const told = await work("give_back", { job: name, reason: "The buyer is right." });
    expect(words(told)).toMatch(/^Nothing has to be done to accept the turn-down of ".+"\. Without a dispute until .+ the buyer gets the money back by itself\.$/);
    expect(told.data.ask).toBeUndefined();
    expect(bot.ctx.asks.find("accept_turn_down", job.task!)).toBeNull();
  }, 60_000);
});
