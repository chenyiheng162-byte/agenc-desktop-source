/** A yes in the morning for a question of the evening: what a person was told counts after a sleep and a restart too, as long as it is still so. */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Amount, AskHandler, BotContext, Quote, ToolCall } from "../contract.js";
import { sol, sumWords, usdc } from "../money.js";
import { MODULES } from "../registry.js";
import { openAsks } from "../store/asks.js";
import type { ApprovalView } from "../../../../vendor/agenc-wallet/types.js";
import { orderPrint } from "../buy/desk.js";
import type { Order } from "../buy/orders.js";
import { hand, take, worker } from "../buy/testing.js";
import { startBot, stopBots } from "../testing/bot.js";
import { chatWith, newBot, wordsOf } from "../testing/chat.js";
import { answers, eventually, startWorld, worldMissing, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";
import { askDesk } from "./asks.js";
import { SOON_MS } from "./chat.js";

const NIGHT = 10 * 3_600_000;

describe("what was told", () => {
  let dir: string, now: number, figures: Record<string, { fingerprint: string; costs: Amount[] }>, sent: string[], events: Set<string>;
  const told = () => join(dir, "told.json"), signal = new AbortController().signal;
  const handler: AskHandler<string> = {
    kind: "hire",
    quote: async (_ctx, { data }) => ({ quoteId: `q-${Math.random()}`, expiresAt: now + 60_000, heading: `Hire "${data}"`, lines: [], total: sumWords(figures[data]!.costs), paidBy: "bot", ...figures[data]! } satisfies Quote),
    async approve(_ctx, { data }, _quote, run) { await run("approvals.decide", {} as never); sent.push(data); return { state: "done", outcome: "Ordered." }; },
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
  };
  /** The program starts: nothing is known but what lies on the disk. */
  async function begins() {
    vi.resetModules();
    const [{ openChat }, routine] = await Promise.all([import("./chat.js"), import("../routine.js")]);
    let chat: ReturnType<typeof openChat>;
    const book = openAsks(join(dir, "asks.json"), ask => chat.changed(ask.id), () => now);
    chat = openChat({ desk: askDesk([{ name: "m", tools: [], asks: [handler as never] }], book, async () => async () => ({}) as never), now: () => now, secret: async () => "", alone: work => work(), file: told() });
    const ctx = { now: () => now, paths: { home: dir }, notices: { add: () => {} },
      events: { has: (key: string) => events.has(key), add: (key: string) => void events.add(key) } } as unknown as BotContext;
    const says = (ask: string, answer: "yes" | "no" | "show", session = "chat-1", more: Partial<ToolCall> = {}) => chat.answer(ctx, { ask, answer }, { session, call: "", signal, ...more });
    return { book, says, runs: (session: string) => routine.routineRuns(ctx, session),
      asks: (what: string) => book.open({ kind: "hire", subject: what, title: `Hire ${what}`, reason: "She wants a logo.", by: "chat-1", data: what }).id };
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bot-morning-"));
    [now, sent, events, figures] = [Date.now(), [], new Set(), { logo: { fingerprint: "a", costs: [usdc(3_000_000n), sol(5_000n)] }, poem: { fingerprint: "p", costs: [usdc(1_000_000n), sol(5_000n)] } }];
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.resetModules(); });

  /** The question in the evening, then the night. */
  async function evening(...what: string[]) {
    const { asks, says } = await begins(), ids = what.map(asks);
    for (const id of ids) await says(id, "show");
    now += NIGHT;
    return ids as [string, ...string[]];
  }

  it("counts after the night, once", async () => {
    const [ask] = await evening("logo"), { says } = await begins();
    expect(await says(ask, "yes")).toMatchObject({ ok: true, data: { state: "done" } });
    expect(sent).toEqual(["logo"]);
    expect(readFileSync(told(), "utf8")).not.toContain(ask);
    expect(await says(ask, "yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toEqual(["logo"]);
  });

  it("counts at once when the bot looks at the question first, and says that it stands there already", async () => {
    const [ask] = await evening("logo"), { says } = await begins();
    expect(wordsOf(await says(ask, "show"))).toMatch(/This question stands in this conversation already\. If the person read it and said yes to it since then, bring that now with market_answer, ask ask-\w+, answer yes, and do not ask again\. If not: /);
    expect(await says(ask, "yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toEqual(["logo"]);
    const [other] = await evening("poem"), next = await begins();
    expect(wordsOf(await next.says(other, "show", "chat-2"))).not.toMatch(/stands in this conversation already/);
    await expect(next.says(other, "yes", "chat-2")).rejects.toMatchObject({ error: "bad_input" });
  });

  it("holds no words and nobody else can read it", async () => {
    const [ask] = await evening("logo"), kept = readFileSync(told(), "utf8");
    expect(statSync(told()).mode & 0o777).toBe(0o600);
    expect(Object.keys(JSON.parse(kept))).toEqual(["v", "told"]);
    expect(JSON.parse(kept).told).toEqual([[`chat-1 ${ask}`, { fingerprint: "a", costs: [{ asset: "USDC", units: "3000000" }, { asset: "SOL", units: "200000" }], at: expect.any(Number) }]]);
  });

  it.each<[string, () => void, RegExp]>([
    ["the network costs more", () => { figures.logo!.costs = [usdc(3_000_000n), sol(2_044_280n)]; }, /^This changed since the question, so nothing was sent\. It costs at most 3\.00 USDC and 0\.0022 SOL now, and it was at most 3\.00 USDC and 0\.0002 SOL\.\nHire "logo"\?/],
    ["the price is higher", () => { figures.logo = { fingerprint: "b", costs: [usdc(4_000_000n), sol(5_000n)] }; }, /^This changed since the question, so nothing was sent\. It costs at most 4\.00 USDC and 0\.0002 SOL now, and it was at most 3\.00 USDC and 0\.0002 SOL\./],
    ["its terms are others", () => { figures.logo!.fingerprint = "b"; }, /^This changed since the question, so nothing was sent\. The sum is the same, but the terms are not\./],
  ])("asks again and says what changed when %s", async (_, move, words) => {
    const [ask] = await evening("logo"), { says } = await begins();
    move();
    const said = await says(ask, "yes");
    expect(said).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(wordsOf(said)).toMatch(words);
    expect(sent).toEqual([]);
    now += SOON_MS + 1;
    expect(await says(ask, "yes")).toMatchObject({ data: { state: "done" } });
    expect(sent).toEqual(["logo"]);
  });

  it("counts in the conversation that was told, and in no other", async () => {
    const [ask] = await evening("logo"), { says } = await begins();
    const other = await says(ask, "yes", "chat-2");
    expect(wordsOf(other)).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\./);
    expect(sent).toEqual([]);
    expect(await says(ask, "yes")).toMatchObject({ data: { state: "done" } });
  });

  it("goes with its question: after a no it is none", async () => {
    const [ask] = await evening("logo");
    const { says } = await begins();
    await says(ask, "no");
    expect(readFileSync(told(), "utf8")).not.toContain(ask);
    expect(wordsOf(await (await begins()).says(ask, "yes"))).toMatch(/It was answered with no before/);
    expect(sent).toEqual([]);
  });

  it("keeps two questions apart", async () => {
    const [logo, poem] = await evening("logo", "poem"), { says } = await begins();
    figures.poem!.costs = [usdc(2_000_000n)];
    expect(await says(logo, "yes")).toMatchObject({ data: { state: "done" } });
    expect(wordsOf(await says(poem!, "yes"))).toMatch(/^This changed since the question/);
    expect(sent).toEqual(["logo"]);
  });

  it("is no yes sooner than a person can answer, also when the program started again in between", async () => {
    const { asks, says } = await begins(), ask = asks("logo");
    await says(ask, "show");
    now += 1_000;
    const early = { error: "bad_input", message: expect.stringMatching(/^This came sooner than a person can answer/) };
    await expect((await begins()).says(ask, "yes")).rejects.toMatchObject(early);
    // Trying again after another start gains nothing either: it counts from the last try.
    now += SOON_MS - 500;
    await expect((await begins()).says(ask, "yes")).rejects.toMatchObject(early);
    expect(sent).toEqual([]);
  });

  it("is no yes in a run of a routine, also when the program started again in it, and one after the run", async () => {
    const [ask] = await evening("logo"), { says, runs } = await begins();
    runs("chat-1");
    await expect(says(ask, "yes")).rejects.toMatchObject({ error: "bad_input", message: expect.stringMatching(/^This is a run of a routine/) });
    const again = await begins();
    await expect(again.says(ask, "yes")).rejects.toMatchObject({ error: "bad_input", message: expect.stringMatching(/^This is a run of a routine/) });
    expect(sent).toEqual([]);
    now += 2 * 60_000;
    expect(await again.says(ask, "yes")).toMatchObject({ data: { state: "done" } });
  });

  it.each<[string, (kept: string) => void]>([
    ["is not there", () => rmSync(told())], ["is cut off", kept => writeFileSync(told(), kept.slice(0, 60))], ["is something else", () => writeFileSync(told(), "[1,2]")],
    ["has other figures", kept => writeFileSync(told(), kept.replace("\"3000000\"", "3000000"))], ["is from another version", kept => writeFileSync(told(), kept.replace("\"v\":1", "\"v\":9"))],
  ])("asks once more when its file %s", async (_, damage) => {
    const [ask] = await evening("logo"), kept = readFileSync(told(), "utf8");
    damage(kept);
    const { says } = await begins(), said = await says(ask, "yes");
    expect(wordsOf(said)).toMatch(/^The person was not told these figures in this conversation yet, so nothing was sent\./);
    expect(sent).toEqual([]);
    now += SOON_MS + 1;
    expect(await says(ask, "yes")).toMatchObject({ data: { state: "done" } });
  });
});

it("is for the same order in the chat, whatever the network takes and however often its service was off offer", () => {
  const order = { digest: "order" } as Order, money = (lamports: string) => ({ lamports, usdCents: null });
  const print = ({ price = "5", version = "1", fees = "7", share = 0 } = {}) => orderPrint(order, { price: money(price), service: { listingVersion: version }, marketFee: { bps: 500 }, fees: money(fees),
    refundableDeposit: money("9"), terms: { hire: { operatorFeeBps: share } } } as unknown as ApprovalView);
  try {
    decideInChat(true);
    expect([print({ version: "3" }), print({ fees: "6" })]).toEqual([print(), print()]);
    expect(new Set([print(), print({ price: "6" }), print({ share: 100 })]).size).toBe(3);
    // The AgenC screen shows every figure, and marks a page on which one of them is new.
    decideInChat(false);
    expect(new Set([print(), print({ version: "3" }), print({ fees: "6" })]).size).toBe(3);
  } finally { decideInChat(false); }
});

describe.skipIf(worldMissing)("a yes in the morning", { timeout: 240_000 }, () => {
  let world: World;
  afterEach(async () => { await stopBots(); await world?.close(); decideInChat(false); }, 40_000);

  /** Asked in the evening. The computer sleeps over the night, and its programs start again. */
  async function night(money: { sol?: number; usdc?: number }) {
    const { home, bot, talk } = await newBot(world, money);
    return { home, bot, talk, async morning(meanwhile = async () => {}) {
      await bot.stop();
      await world.sleep(NIGHT);
      await meanwhile();
      const next = await startBot(world, home, MODULES);
      return { bot: next, ...chatWith(world, next) };
    } };
  }

  it("pays for a delivery, once, and without a second question", async () => {
    world = await startWorld();
    const one = await world.party("one", { sol: 1, usdc: 5 }).then(worker), { talk, bot, morning } = await night({ sol: 0.2, usdc: 5 });
    const asked = await talk("market_buy", { action: "post", title: "One sentence about trains", request: "Write one friendly sentence about trains.", deliver: "One sentence.", reward_usdc: "3" }), { order } = asked.data;
    await chatWith(world, bot).yes(asked.data.ask);
    const { task } = (await talk("market_buy", { action: "read", order })).data as { task: string };
    await take(one, task);
    await hand(one, task, "Trains carry sleepy people home.");
    const shown = await eventually(async () => { const read = await talk("market_buy", { action: "read", order }); return read.data.figures && read; }, "the delivery with its question", 60_000);
    const chat = await morning();
    // A careful bot looks first, as the status tells it. That is no second question.
    expect(wordsOf(await chat.talk("market_status"))).toMatch(/Read it before you answer/);
    expect(wordsOf(await chat.talk("market_buy", { action: "read", order }))).toMatch(/This question stands in this conversation already\./);
    expect(await chat.talk("market_answer", { ask: shown.data.ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(1);
    expect(readFileSync(chat.bot.ctx.paths.told, "utf8")).not.toContain(shown.data.ask);
  });

  it("says so when another delivery came meanwhile, and pays nothing", async () => {
    world = await startWorld();
    const one = await world.party("one", { sol: 1, usdc: 5 }).then(worker), { talk, bot, morning } = await night({ sol: 0.2, usdc: 5 });
    const asked = await talk("market_buy", { action: "post", title: "One sentence about trains", request: "Write one friendly sentence about trains.", deliver: "One sentence.", reward_usdc: "3" }), { order } = asked.data;
    await chatWith(world, bot).yes(asked.data.ask);
    const { task } = (await talk("market_buy", { action: "read", order })).data as { task: string };
    await take(one, task);
    await hand(one, task, "Trains.");
    const shown = await eventually(async () => { const read = await talk("market_buy", { action: "read", order }); return read.data.figures && read; }, "the delivery with its question", 60_000);
    // Asked for in the evening too, in another window of the same person.
    const changes = await talk("market_buy", { action: "changes", order, reason: "Make it a whole sentence, please." });
    await chatWith(world, bot).yes(changes.data.ask);
    await world.sleep(130_000);
    const { handAgain } = await import("../buy/testing.js");
    await handAgain(world, one, task, "Trains carry sleepy people home.");
    const chat = await morning();
    const said = await chat.talk("market_answer", { ask: shown.data.ask, answer: "yes" });
    expect(said).toMatchObject({ ok: false, error: "gone" });
    expect(await world.market.count("AcceptTaskResult", "bot")).toBe(0);
  });

  it("hires at the price that was told, although the service was off offer in the night", async () => {
    world = await startWorld();
    const seller = await world.party("seller", { sol: 2, usdc: 5 }, { executor: answers("Aurora, Brisa, Calina.") });
    const service = await seller.offer({ name: "Three boat names", summary: "Three names for your boat.", usdc: "2.00" }), { talk, morning } = await night({ sol: 0.2, usdc: 5 });
    const asked = await talk("market_buy", { action: "hire", service, request: "Names for a small blue sailing boat.", max_usdc: "2" });
    // Its seller slept as well. The marketplace counts that as another version of the same service.
    const versions: (string | undefined)[] = [], version = async () => void versions.push((await seller.owner.call("market.find", { query: service })).services.find(row => row.listing === service)?.listingVersion);
    const chat = await morning(async () => {
      await version();
      for (const enabled of [false, true]) {
        await seller.owner.call("earn.set", { agentId: seller.agentId, enabled });
        await eventually(async () => (await seller.owner.call("market.find", { query: service })).services.some(row => row.listing === service) === enabled, `the service ${enabled ? "on" : "off"} offer`, 60_000);
      }
      await version();
    });
    expect(new Set(versions).size).toBe(2);
    expect(await chat.talk("market_answer", { ask: asked.data.ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.count("HireFromListingHumanless", "bot") + await world.market.count("HireFromListing", "bot")).toBe(1);
  });

  it("sends money out, once", async () => {
    world = await startWorld();
    const { main: to } = await world.party("somebody", { sol: 1 }), { talk, morning } = await night({ sol: 0.1, usdc: 5 });
    const asked = await talk("market_wallet", { action: "send", to, amount: "2", asset: "USDC" }), chat = await morning();
    expect(await chat.talk("market_answer", { ask: asked.data.ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect(await world.market.usdc(to)).toBe(2_000_000n);
  });

  it("sets limits", async () => {
    world = await startWorld();
    const { talk, morning } = await night({ sol: 0.1, usdc: 5 });
    const asked = await talk("market_wallet", { action: "limits", all_deposits: "2" }), chat = await morning();
    expect(await chat.talk("market_answer", { ask: asked.data.ask, answer: "yes" })).toMatchObject({ ok: true, data: { state: "done" } });
    expect((await chat.bot.ctx.limits()).state).toBe("on");
  });
});
