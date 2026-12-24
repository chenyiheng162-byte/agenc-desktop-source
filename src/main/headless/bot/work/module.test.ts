/** A job from the list to the pay, through the genuine wallet service on a local chain. What counts is counted there. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { runBot, startBot } from "../testing/bot.js";
import { eventually, sampleLimits, worldMissing } from "../testing/world.js";
import { OTHERS_WORDS } from "../words.js";
import { module as owner } from "../owner/module.js";
import { status } from "../status/module.js";
import { module } from "./module.js";
import { scene, type Scene } from "./testing/scene.js";
import { firstLine } from "../testing/words.js";

let at: Scene | undefined;
afterEach(async () => { await at?.close(); at = undefined; }, 40_000);
const HOUR = 3_600_000;
const text = (answer: object) => (answer as { text?: string }).text ?? (answer as { message: string }).message;

describe.skipIf(worldMissing)("a job inside the limits", () => {
  for (const [currency, pay, price] of [["USDC", "0.95 USDC", { usdc: "1.00" }], ["SOL", "0.0095 SOL", { sol: 0.01 }]] as const) {
    it(`is found, taken once, done, delivered once, paid and announced once, in ${currency}`, async () => {
      const { world, buyer, work, once, states, closed, notice } = at = await scene();
      const job = await buyer.post({ request: "List three open mails.\nOne line each.", ...price, checks: ["Three lines"] });
      const got = await work("next", { wait_seconds: 20 });
      expect(got).toMatchObject({ ok: true, data: { state: "yours", title: "List three open mails", text: "List three open mails.\nOne line each.", checks: ["Three lines"], files: [], round: 0 } });
      expect(got.data.about).toBe(OTHERS_WORDS);
      // Somebody else's job is no order for a service of the bot.
      expect(got.data.service).toBeUndefined();
      expect(text(got)).toContain(`It pays ${pay}.`);
      expect(text(got).length).toBeLessThanOrEqual(900);
      expect(got.data.minutes_left).toBeGreaterThan(45);
      expect(readFileSync(join(got.data.folder, "JOB.md"), "utf8")).toContain("One line each.");
      // Asked again it is the same job, not a second one.
      expect((await work("next")).data.job).toBe(got.data.job);
      // The address of the task tells it from another one with the same title. There is one time to hand it in, wherever a bot reads it.
      expect((await work("list")).data).toMatchObject({ about: OTHERS_WORDS, jobs: [{ job: got.data.job, task: job.task, deliver_by: got.data.deliver_by }] });
      expect(await module.status!(at.bot.ctx)).toMatchObject({ jobs: [{ job: got.data.job, task: job.task }] });

      const sent = await work("deliver", { job: got.data.job, text: "One\nTwo\nThree" });
      expect(sent).toMatchObject({ ok: true, data: { about: OTHERS_WORDS, title: "List three open mails", state: "sent" } });
      expect(text(sent)).toMatch(/ The deposit of 0\.\d+ (USDC|SOL) is back in the bot's wallet\. /);
      expect(text(sent)).toMatch(/\nAsk the person this in your answer: .* shall I set up a routine that looks every 2 hours and tells you what is new\?$/);
      // The same call delivered again changes nothing.
      expect(await work("deliver", { job: got.data.job, text: "One\nTwo\nThree" })).toMatchObject({ ok: true, data: { state: "sent" } });
      expect(text(await work("read", { job: got.data.job }))).toContain("No answer from the buyer is known yet.");
      expect((await buyer.approve(job.id)).status).toBe("paid");
      const told = await notice("paid");
      expect(firstLine(told)).toBe(`Payment received: ${pay} for "List three open mails". It is final.`);
      // The deposit stands in the receipt of its job, as it was named when it came back.
      expect(told).toContain(`\nDeposit back: ${/The deposit of (\S+ \w+) is back/.exec(text(sent))![1]}\n`);
      await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1], ["ReleaseClaim", 0]);
      expect(states()).toEqual(["claimed", "given", "delivered"]);
      expect(at.bot.ctx.events.last("paid", 10)).toHaveLength(1);
      closed();
      expect(await world.market.count("AcceptTaskResult")).toBe(1);
    }, 60_000);
  }

  it("goes on with the next job until the limits are used up, and finishes the last one after that", async () => {
    const { buyer, work, once, bot } = at = await scene({ limits: { work: { kinds: ["text"], jobs: 2, perJobCents: 100, totalCents: 200, minPayCents: 50 } } });
    for (const request of ["Name one bird.", "Name one fish.", "Name one tree."]) await buyer.post({ request, usdc: "1.00" });
    const first = await work("next", { wait_seconds: 20 });
    // The job in hand needs no name.
    expect(await work("deliver", { text: "A tern." })).toMatchObject({ ok: true, data: { state: "sent", job: first.data.job } });
    const second = await work("next", { wait_seconds: 20 });
    expect(second).toMatchObject({ ok: true, data: { state: "yours" } });
    expect(second.data.job).not.toBe(first.data.job);
    await bot.ask("limits.off");
    expect(await work("deliver", { job: second.data.job, text: "A cod." })).toMatchObject({ ok: true, data: { state: "sent" } });
    expect(await work("next")).toMatchObject({ ok: false, error: "off" });
    await once(["ClaimTaskWithJobSpec", 2], ["SubmitTaskResult", 2]);
  }, 60_000);

  it("says why a job is left out, and takes nothing", async () => {
    const { buyer, work, once } = at = await scene({ limits: { work: { kinds: ["text"], jobs: 3, perJobCents: 100, totalCents: 200, minPayCents: 200 } } });
    await buyer.post({ request: "Name one bird.", usdc: "1.00" });
    await buyer.post({ request: "Make a table.", usdc: "3.00", files: ["table.csv"] });
    const none = await eventually(async () => { const said = await work("next"); return said.data.left_out?.length === 2 && said; });
    expect(none.data.state).toBe("nothing");
    expect(Object.fromEntries(none.data.left_out.map((row: { title: string | null; why: string[] }) => [row.title, row.why]))).toEqual({
      // Its pay alone says enough, so nobody read its text.
      null: ["Pays less than your minimum of 2.00 USDC."], "Make a table": ["Wants files. Your limits do not allow file jobs."] });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 60_000);

  it("lets the bot read a named job whose text only seems to want another file, and takes it with the same call once more", async () => {
    const { buyer, work, once } = at = await scene();
    const request = "Name one bird.\nAs a PDF or as plain text, as you like.";
    const job = await buyer.post({ request, usdc: "1.00" });
    // It looks for no such job by itself.
    const none = await eventually(async () => { const said = await work("next"); return said.data.left_out?.length === 1 && said; });
    expect(none.data.left_out[0].why).toEqual(["Asks for a PDF. This bot hands in .txt, .md, .csv and .json files."]);
    const first = await work("take", { task: job.task });
    expect(first).toMatchObject({ ok: true, data: { state: "to_read", task: job.task, about: OTHERS_WORDS, request } });
    expect(text(first)).toMatch(/^"Name one bird" is not taken yet\. Asks for a PDF\. .* call take with the same task once more now, without asking the person\./);
    await once(["ClaimTaskWithJobSpec", 0]);
    expect(await work("take", { task: job.task })).toMatchObject({ ok: true, data: { state: "yours", text: request } });
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 60_000);

  it("asks once for the registration, before any limits, and then only for each job that is named", async () => {
    const { work, bot, world, home, buyer, once } = at = await scene({ mayWork: false, modules: [module, status] });
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const said = async () => text(await bot.tool("market_status"));
    expect(await said()).toContain("The bot may not take paid jobs yet. If the person wants it to, market_work with action next asks for it.");
    const asked = await work("next");
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(text(asked)).toMatch(/^The bot may not take paid jobs yet, that needs a yes once\. On the same screen the person can also set limits: what the bot may do alone\. It waits for a yes on the AgenC screen/);
    for (const again of [await work("next"), await work("take", { task: job.task })]) expect(again.data.ask).toBe(asked.data.ask);
    expect(bot.ctx.asks.list("open").map(ask => ask.kind)).toEqual(["register"]);
    expect(await bot.yes(asked.data.ask)).toMatchObject({ ask: { state: "done",
      outcome: "The bot is registered for paid work. No limits are set, so it asks you about every single job.", next: "You can set limits here. Then write to your bot: Find a job." } });
    // The yes is noted at once, and the wallet service registers right after it.
    await eventually(async () => await world.market.count("RegisterAgent", "bot") === 1, "the registration on the chain");
    const off = await eventually(async () => { const now = await work("next"); return !now.ok && now.error === "off" && now; }, "the word about the limits", 30_000);
    expect(text(off)).toMatch(/^No limits for paid work are set\. The bot takes no job by itself\. Action take with one named task asks the person for that one job, each time\. /);
    expect(await said()).toContain("The bot is registered for paid work.");
    // One named job, by the link a person copies, opens the question about this job and nothing else.
    const one = await eventually(async () => { const now = await work("take", { task: `Take this job: https://agenc.ag/tasks/${job.task}` }); return now.data?.state === "asked" && now; }, "the question about the job", 30_000);
    expect(text(one)).toMatch(/^Taking "Name one bird of the coast" needs a yes, because no limits for paid work are set\. It waits for a yes on the AgenC screen until /);
    expect(bot.ctx.asks.list("open")).toMatchObject([{ id: one.data.ask, kind: "claim", subject: job.task }]);
    await once(["ClaimTaskWithJobSpec", 0]);
    // A no to this job counts, also when limits are set later that would allow it.
    await bot.no(one.data.ask);
    await bot.ask("limits.set", { limits: sampleLimits(world.now()), secret: home.secret });
    expect((await eventually(async () => { const now = await work("next"); return now.ok && now; })).data).toMatchObject({ state: "nothing", left_out: [{ task: job.task, why: ["You said no to this job."] }] });
    expect(await work("take", { task: job.task })).toMatchObject({ ok: false, error: "declined" });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 90_000);

  it("does not offer a registration the owner's wallet cannot pay, names the sum, and takes the yes once the money is there", async () => {
    const { work, bot, world, home } = at = await scene({ mayWork: false, money: { sol: 0.001 }, mainSol: 0.001 });
    const { ask } = (await work("next")).data;
    await expect(bot.ask("asks.quote", { id: ask })).rejects.toMatchObject({ error: "low_money", again: "later",
      message: expect.stringMatching(/^Your wallet has too little for this\. It needs 0\.0\d SOL more\. The page Money shows where to send it\.$/) });
    expect(bot.ctx.asks.get(ask)!.state).toBe("open");
    await world.market.fund(home.config.owner, 0.1);
    expect(await bot.yes(ask)).toMatchObject({ ask: { state: "done" } });
    await eventually(async () => await world.market.count("RegisterAgent", "bot") === 1, "the registration on the chain");
  }, 60_000);

  it("says of an address that nobody can read yet that it may be new, and refuses any other place", async () => {
    const { work } = at = await scene();
    const fresh = await eventually(async () => { const now = await work("take", { task: "https://agenc.ag/tasks/swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC" }); return !now.ok && now; });
    expect(fresh).toMatchObject({ error: "gone", again: "later", message: expect.stringContaining("When it was posted a moment ago, try again in a minute.") });
    expect(await work("take", { task: "https://example.com/tasks/swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC" })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^That is not a link to a job on agenc\.ag\./) });
  }, 60_000);
});

describe.skipIf(worldMissing)("a job when the bot's wallet has too little", () => {
  it("asks the owner for exactly what is missing, says so to the bot, and goes on once it is there", async () => {
    const { buyer, bot, work, once } = at = await scene({ money: { sol: 0.2 }, modules: [module, owner], mainUsdc: 5 });
    await buyer.post({ request: "Name one bird of the coast.", usdc: "4.00" });
    const poor = await eventually(async () => { const said = await work("next"); return !said.ok && said; }, "the word about the money");
    expect(poor).toMatchObject({ error: "low_money", again: "later", data: { state: "asked" } });
    expect(text(poor)).toMatch(/^The bot's wallet needs 0\.40 USDC more to take the next job\. That is asked for on the AgenC screen\. It waits for a yes on the AgenC screen until /);
    const [ask] = bot.ctx.asks.list("open");
    expect(ask).toMatchObject({ kind: "top_up", title: "Add 0.40 USDC to the bot's wallet", data: { asset: "USDC", units: "400000" } });
    // Asked again it is the same request.
    expect((await work("next")).data.ask).toBe(ask!.id);
    expect(bot.ctx.asks.list("open")).toHaveLength(1);
    expect(await bot.yes(ask!.id)).toMatchObject({ ask: { state: "done" } });
    expect((await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.ok && said.data.state === "yours" && said; }, "the job", 45_000)).data.title).toBe("Name one bird of the coast");
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 90_000);
});

describe.skipIf(worldMissing)("a job with faults", () => {
  it("S: sleeps three hours with the job in hand, says what that costs, and still delivers", async () => {
    const { world, buyer, home, work, once, sleep, notice } = at = await scene();
    const usdc = () => world.market.usdc(home.config.bot);
    const before = await usdc();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    expect(await usdc()).toBe(before - 300_000n);
    await sleep(3 * HOUR);
    expect(await notice("attention")).toMatch(/^The first hour of the job "Name one bird of the coast" is over, probably while this computer slept. The deposit of 0.30 USDC now comes back only with the delivery, until /);
    const again = await work("next");
    expect(again.data).toMatchObject({ state: "yours", job: got.data.job });
    // The time that is left is now the job's own, not the free hour's.
    expect(again.data.minutes_left).toBeGreaterThan(24 * 60);
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    expect(await usdc()).toBe(before);
    await buyer.approve(job.id);
    await notice("paid");
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 60_000);

  it("S: gives a job back by itself when no bot opened it, with the deposit", async () => {
    const { world, buyer, home, bot, work, once, notice, states } = at = await scene();
    const before = await world.market.usdc(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.finalize(false);
    // The claim is not final when the call ends, so the bot never saw the text. Then nobody comes back.
    const taking = work("next", { wait_seconds: 5 });
    await eventually(() => world.market.count("ClaimTaskWithJobSpec", "bot"), "the claim");
    await world.market.finalize(true);
    const got = await taking;
    expect(got.ok).toBe(true);
    bot.ctx.log("the bot is gone now");
    const file = join(home.paths.home, "state", "work.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    saved.jobs[0].givenAt = null;
    await bot.stop();
    writeFileSync(file, JSON.stringify(saved));
    await at.restart();
    await at.sleep(41 * 60_000);
    // Whoever woke the computer has two minutes to ask for the job.
    await new Promise(resolve => setTimeout(resolve, 2_500));
    expect(states()).not.toContain("given_back");
    await world.sleep(3 * 60_000);
    await eventually(() => at!.states().includes("given_back"), "the return");
    expect(await notice("attention")).toBe('No bot opened the job "Name one bird of the coast". Given back. The deposit of 0.30 USDC came back.');
    expect(await world.market.usdc(home.config.bot)).toBe(before);
    await once(["ClaimTaskWithJobSpec", 1], ["ReleaseClaim", 1], ["SubmitTaskResult", 0]);
    expect(states().at(-1)).toBe("given_back");
  }, 60_000);

  it("keeps a job while this computer's clock is three days ahead, because the marketplace's clock counts", async () => {
    const { world, buyer, home, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await at.bot.stop();
    at.bot = await startBot({ ...world, now: () => world.now() + 72 * HOUR }, home, [module]);
    await eventually(() => at!.bot.background.context(), "the bot to be back");
    const again = await eventually(async () => { const said = await work("next"); return said.ok && said; });
    expect(again.data).toMatchObject({ state: "yours", job: got.data.job });
    expect(again.data.minutes_left).toBeGreaterThan(40);
    expect(again.data.minutes_left).toBeLessThanOrEqual(50);
    // A few rounds of the background part later the bot still has it.
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(await work("deliver", { job: got.data.job, text: "A tern." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 1], ["ReleaseClaim", 0]);
    expect((await buyer.job(job.id)).status).toBe("delivered");
  }, 90_000);

  it("S: closes a job whose time ran out in a long sleep, once, and says what was lost", async () => {
    const { world, buyer, home, work, once, sleep, notice, states } = at = await scene({ hours: 48 });
    const sol = () => world.market.balance(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00", days: 1 });
    await work("next", { wait_seconds: 20 });
    const held = await sol();
    await sleep(24 * HOUR + 60_000);
    await eventually(() => states().some(state => state === "given_back" || state === "lost"), "the end of the job", 30_000);
    expect(await eventually(async () => { const said = await notice("attention"); return /was not handed in in time|was not delivered/.test(said) && said; })).toContain("The deposit of 0.30 USDC went to the buyer.");
    // The rent of the claim is back.
    expect(await sol()).toBeGreaterThan(held);
    expect((await work("next")).data.state).toBe("nothing");
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 0]);
    at.closed();
  }, 60_000);

  it("S: says what was lost when even the claim ran out in the sleep", async () => {
    const { world, buyer, home, work, once, sleep, notice } = at = await scene({ hours: 72 });
    const before = await world.market.usdc(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00", days: 1 });
    await work("next", { wait_seconds: 20 });
    await sleep(27 * HOUR);
    const told = await eventually(async () => { const said = await notice("attention"); return /was not handed in in time|was not delivered/.test(said) && said; }, "the word about the deposit", 60_000);
    expect(told).toContain("The deposit of 0.30 USDC went to the buyer.");
    expect(await world.market.usdc(home.config.bot)).toBe(before - 300_000n);
    expect((await work("list")).data.jobs).toEqual([]);
    await once(["SubmitTaskResult", 0]);
    at.closed();
  }, 90_000);

  it("N: keeps the work while the network is away and sends it once when it is back", async () => {
    const { world, buyer, work, once, states } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.market.cut(true);
    const kept = await work("deliver", { job: got.data.job, text: "The tern." });
    expect(kept).toMatchObject({ ok: true, data: { state: "sending" } });
    // It is done. Nothing asks the bot to do it once more, and who asked about this job is not sent to look for another one.
    expect(await work("read", { job: got.data.job })).toMatchObject({ ok: true, data: { state: "sending" }, text: expect.stringMatching(/ is done and waits to be sent\. AgenC sends it by itself\. Do not repeat it\.$/) });
    await once(["SubmitTaskResult", 0]);
    await world.market.cut(false);
    await eventually(() => states().includes("delivered"), "the delivery", 30_000);
    await once(["SubmitTaskResult", 1]);
    at.closed();
  }, 90_000);

  it("does not send a delivery the person said no to, says so, and gives the job back when the bot is told to", async () => {
    const { world, buyer, bot, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.market.cut(true);
    expect(await work("deliver", { text: "The tern." })).toMatchObject({ data: { state: "sending" } });
    // The wallet service asks for a yes to a delivery only in rare cases, so the question is put here by hand.
    const ask = bot.ctx.asks.open({ kind: "deliver", subject: job.task!, title: "Hand in the bird", reason: "Only for this test.", by: "chat-1", data: { job: got.data.job, task: job.task! } });
    expect((await work("next")).data).toMatchObject({ state: "asked", ask: ask.id });
    await bot.no(ask.id);
    await world.market.cut(false);
    for (const action of ["next", "read"]) expect(await work(action, action === "read" ? { job: got.data.job } : {})).toMatchObject({ ok: true, data: { state: "declined" }, text: expect.stringMatching(/it is not sent: the answer to sending it was no\. .* call deliver once more/) });
    await new Promise(resolve => setTimeout(resolve, 3_000));
    await once(["SubmitTaskResult", 0]);
    expect(await work("give_back", { reason: "The person does not want it sent." })).toMatchObject({ data: { state: "given_back" } });
    await once(["ReleaseClaim", 1]);
  }, 90_000);

  it("sends a delivery by the person's yes and not beside it, when the background part is due while the yes waits for its turn", async () => {
    const { world, buyer, home, bot, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.market.cut(true);
    expect(await work("deliver", { text: "The tern." })).toMatchObject({ data: { state: "sending" } });
    const { id } = bot.ctx.asks.open({ kind: "deliver", subject: job.task!, title: "Hand in the bird", reason: "Only for this test.", by: "chat-1", data: { job: got.data.job, task: job.task! } });
    await world.market.cut(false);
    const { quote } = await eventually(() => bot.ask("asks.quote", { id }).catch(() => null), "the figures", 30_000);
    let go!: () => void;
    void bot.ctx.alone("work", () => new Promise<void>(resolve => { go = resolve; }));
    const due = module.tick!(bot.ctx);
    const yes = bot.ask("asks.approve", { id, quoteId: quote!.quoteId, secret: home.secret });
    await eventually(() => bot.ctx.asks.get(id)!.state === "approved", "the yes");
    go();
    await due;
    await once(["SubmitTaskResult", 0]);
    expect(await yes).toMatchObject({ ask: { state: "done", outcome: "The work was handed in." } });
    await once(["SubmitTaskResult", 1]);
    at.closed();
  }, 90_000);

  it("takes, hands in and gives back once when each is called twice at the same moment, with the background part beside them", async () => {
    const { buyer, bot, work, once } = at = await scene();
    const [bird, fish] = [await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" }), await buyer.post({ request: "Name one fish of the sea.", usdc: "1.00" })];
    const twice = async (state: string, action: string, more: object) => {
      const [one, other] = await Promise.all([work(action, more), work(action, more), module.tick!(bot.ctx)]);
      for (const answer of [one, other]) expect(answer, action).toMatchObject({ ok: true, data: { state } });
      return one.data.job as string;
    };
    const job = await twice("yours", "take", { task: bird.task });
    await twice("sent", "deliver", { job, text: "The tern." });
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
    const second = await twice("yours", "take", { task: fish.task });
    await Promise.all([work("give_back", { job: second }), work("give_back", { job: second }), module.tick!(bot.ctx)]);
    await once(["ClaimTaskWithJobSpec", 2], ["SubmitTaskResult", 1], ["ReleaseClaim", 1]);
    expect(at.states()).toEqual(["claimed", "given", "delivered", "claimed", "given", "given_back"]);
    at.closed();
  }, 90_000);

  it("N: takes a job soon after a node of the network that did not know it yet has caught up", async () => {
    const { world, buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.behind(job.task!, 5_000);
    const none = await work("next");
    expect(none.data.left_out?.[0]?.why ?? ["The marketplace does not show it yet, or it is gone."]).toEqual(["The marketplace does not show it yet, or it is gone."]);
    await eventually(async () => (await work("next", { wait_seconds: 30 })).data?.state === "yours", "the job", 45_000);
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 90_000);

  it("N: says that the marketplace is busy, and takes the job in the same call once it answers", async () => {
    const { world, buyer, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.busy(8_000);
    expect(await work("next")).toMatchObject({ ok: true, data: { state: "looking" }, text: expect.stringMatching(/^The marketplace is busy/) });
    expect((await eventually(async () => { const said = await work("next", { wait_seconds: 40 }); return said.data?.state === "yours" && said; }, "the job", 60_000)).data.title).toBe("Name one bird of the coast");
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 90_000);

  it("R: tells a refusal of the wallet as it is, and only a passing fault as one that mends itself", async () => {
    const { buyer, bot, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    const wallet = bot.ctx.wallet as { call: unknown }, real = wallet.call;
    const refuse = (code: string, message: string) => { wallet.call = async (method: string, ...rest: unknown[]) => {
      if (method === "work.write") throw new WalletClientError(code as never, message);
      return (real as (...args: unknown[]) => Promise<unknown>)(method, ...rest);
    }; };
    refuse("NOT_FOUND", "This agent does not hold this job.");
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ ok: false, error: "failed", again: "later", message: "It could not be handed in. This agent does not hold this job. Read the job again with action read." });
    refuse("BUSY", "The Solana connection is busy.");
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ ok: true, data: { state: "sending" } });
    wallet.call = real;
    await eventually(() => at!.states().includes("delivered"), "the delivery", 30_000);
    await once(["SubmitTaskResult", 1]);
  }, 60_000);

  it("L: takes and delivers once although the answers to both sends were lost", async () => {
    const { world, buyer, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.loseAnswers(1);
    const got = await work("next", { wait_seconds: 20 });
    expect(got.data.state).toBe("yours");
    await world.market.loseAnswers(1);
    const sent = await work("deliver", { job: got.data.job, text: "The tern." });
    expect(sent.data.state).toBe("sent");
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
    at.closed();
  }, 60_000);

  it("L: a send that never reached the network costs nothing and is made again", async () => {
    const { world, buyer, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.dropSends(1);
    const got = await eventually(async () => { const said = await work("next", { wait_seconds: 10 }); return said.data?.state === "yours" && said; }, "the job", 45_000);
    await world.market.dropSends(1);
    await work("deliver", { job: got.data.job, text: "The tern." });
    await eventually(() => at!.states().includes("delivered"), "the delivery", 30_000);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
    at.closed();
  }, 90_000);

  it("hands out the text only once the claim is final", async () => {
    const { world, buyer, work, states } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await world.market.finalize(false);
    let answered = false;
    const waiting = work("next", { wait_seconds: 5 }).then(said => { answered = true; return said; });
    await eventually(() => states().includes("claimed"), "the claim");
    await new Promise(resolve => setTimeout(resolve, 3_000));
    expect(answered).toBe(false);
    await world.market.finalize(true);
    expect((await waiting).data).toMatchObject({ state: "yours", text: "Name one bird of the coast." });
  }, 60_000);

  it("K: finds its job again after the wallet service was killed, and after the background part ended", async () => {
    const { world, buyer, home, work, once } = at = await scene();
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.killWallet(home.paths);
    const again = await eventually(async () => { const said = await work("next"); return said.ok && said; }, "the wallet service", 30_000);
    expect(again.data).toMatchObject({ state: "yours", job: got.data.job });
    await at.restart();
    expect((await work("read", { job: got.data.job })).data).toMatchObject({ state: "yours", text: "Name one bird of the coast." });
    expect(await work("deliver", { job: got.data.job, text: "The tern." })).toMatchObject({ data: { state: "sent" } });
    await at.restart();
    await buyer.approve(job.id);
    await at.notice("paid");
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 90_000);

  it("K: takes a job in a call that began before the wallet service was opened again, and nobody says that the job was unknown", async () => {
    const { world, buyer, home, work } = at = await scene();
    const waiting = work("next", { wait_seconds: 40 });
    // It has looked once and waits for the next look.
    await new Promise(resolve => { setTimeout(resolve, 2_500); });
    await world.killWallet(home.paths);
    await eventually(async () => !(await at!.bot.ask("status")).ready, "the end of the wallet service", 10_000);
    await eventually(async () => (await at!.bot.ask("status")).ready, "the wallet service", 30_000);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await waiting;
    expect(got).toMatchObject({ ok: true, data: { state: "yours" } });
    expect(got.notices ?? []).toEqual([]);
    expect((await work("list")).notices ?? []).toEqual([]);
  }, 90_000);

  it("K: sends what was handed in after a kill -9 right before the send, once", async () => {
    const { world, buyer, home, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await at.work("next", { wait_seconds: 20 });
    // Handed in, checked and kept, and then everything dies before a word of it reaches the network.
    await world.market.cut(true);
    await at.work("deliver", { job: got.data.job, text: "The tern." });
    await at.bot.stop();
    const run = await runBot(world, home);
    await run.kill();
    await world.market.cut(false);
    at.bot = await startBot(world, home, [module]);
    await eventually(() => at!.states().includes("delivered"), "the delivery", 40_000);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 90_000);

  it("T: tells that somebody else was faster and goes on with another job", async () => {
    const { world, buyer, bot, work, once } = at = await scene();
    const rival = await world.enrolledHome({ sol: 1, usdc: 5 }, { name: "rival" });
    const other = await startBot(world, rival, []);
    await other.mayWork(sampleLimits(world.now()));
    const wanted = await buyer.post({ request: "Name one bird of the coast.", usdc: "2.00" });
    const second = await buyer.post({ request: "Name one fish of the coast.", usdc: "1.00" });
    // Between the look at the list and the claim, the other bot takes the better job.
    const real = bot.ctx.wallet.call.bind(bot.ctx.wallet);
    let raced = false;
    const wallet = bot.ctx.wallet as { call: unknown };
    wallet.call = async (method: string, params: Record<string, unknown>, options?: object) => {
      if (method === "work.apply" && !raced) {
        raced = true;
        const quote = await other.ctx.wallet.call("work.quote", { agentId: rival.config.agentId, task: wanted.task!, action: "claim" });
        other.ctx.presence.wait("rival");
        await (other.ctx.wallet.call as unknown as (m: string, p: object) => Promise<unknown>)("work.apply", { id: quote.id });
      }
      return (real as unknown as (m: string, p: object, o?: object) => Promise<unknown>)(method, params, options);
    };
    await eventually(async () => (await bot.ctx.wallet.call("work.list", { agentId: bot.ctx.agentId })).jobs.length === 2, "both jobs on the list");
    const got = await eventually(async () => { const said = await work("next", { wait_seconds: 20 }); return said.data?.state === "yours" && said; }, "a job", 45_000);
    expect(raced).toBe(true);
    expect(got.data.title).toBe("Name one fish of the coast");
    await work("deliver", { job: got.data.job, text: "The cod." });
    expect(await work("take", { task: wanted.task })).toMatchObject({ ok: false, error: "taken" });
    expect(second.task).toBeTruthy();
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 90_000);

  it("gives a job back at once when the bot cannot do it, with the deposit, and never takes it again", async () => {
    const { world, buyer, home, work, once, states } = at = await scene();
    const before = await world.market.usdc(home.config.bot);
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    const back = await work("give_back", { reason: "I know no birds." });
    expect(back).toMatchObject({ ok: true, data: { state: "given_back", job: got.data.job } });
    expect(text(back)).toContain("The deposit of 0.30 USDC came back.");
    expect(await world.market.usdc(home.config.bot)).toBe(before);
    expect((await work("next")).data.state).toBe("nothing");
    expect(await work("take", { task: job.task })).toMatchObject({ ok: false, error: "gone" });
    await once(["ClaimTaskWithJobSpec", 1], ["ReleaseClaim", 1]);
    expect(states()).toEqual(["claimed", "given", "given_back"]);
  }, 60_000);

  it("L: gives a job back once although the answer was lost", async () => {
    const { world, buyer, home, work, once } = at = await scene();
    const before = await world.market.usdc(home.config.bot);
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.market.loseAnswers(1);
    await work("give_back", { job: got.data.job, reason: "I know no birds." });
    await eventually(() => at!.states().includes("given_back"), "the return", 30_000);
    expect(await world.market.usdc(home.config.bot)).toBe(before);
    await once(["ReleaseClaim", 1]);
    at.closed();
  }, 60_000);

  it("N: gives a job back by itself once the network is there again", async () => {
    const { world, buyer, work, once, states } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    await world.market.cut(true);
    expect(await work("give_back", { job: got.data.job, reason: "I cannot do this." })).toMatchObject({ ok: true, data: { state: "returning" }, text: expect.stringMatching(/ do not repeat it\. market_status shows when it is over\.$/) });
    await world.market.cut(false);
    await eventually(() => states().at(-1) === "given_back", "the return", 45_000);
    expect(await work("read")).toMatchObject({ ok: false, error: "gone", message: "The bot has no job in hand. Look at market_status." });
    await once(["ReleaseClaim", 1], ["SubmitTaskResult", 0]);
  }, 90_000);

  it("lets a second bot wait inside its call for the job after the one another bot works on", async () => {
    const { buyer, work, once } = at = await scene();
    for (const request of ["Name one bird of the coast.", "Name one fish of the coast."]) await buyer.post({ request, usdc: "1.00" });
    const first = await work("next", { wait_seconds: 20 }, "chat-a");
    expect(await work("next", {}, "chat-b")).toMatchObject({ ok: false, error: "busy", again: "later" });
    const second = work("next", { wait_seconds: 45 }, "chat-b");
    await new Promise(resolve => setTimeout(resolve, 2_000));
    expect(await work("deliver", { job: first.data.job, text: "The tern." }, "chat-a")).toMatchObject({ data: { state: "sent" } });
    const got = await second;
    expect(got.data).toMatchObject({ state: "yours" });
    expect(got.data.job).not.toBe(first.data.job);
    await once(["ClaimTaskWithJobSpec", 2]);
  }, 90_000);

  it("gives one job to one bot, also when two ask at once", async () => {
    const { buyer, work, once } = at = await scene();
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await buyer.post({ request: "Name one fish of the coast.", usdc: "1.00" });
    const both = await Promise.all([work("next", { wait_seconds: 10 }, "chat-a"), work("next", { wait_seconds: 10 }, "chat-b")]);
    expect(both.map(said => said.ok ? said.data.state : said.error).sort()).toEqual(["busy", "yours"]);
    await once(["ClaimTaskWithJobSpec", 1]);
  }, 60_000);
});
