/** A question on a card: who sees it, what counts as a person's tap, and what goes on in words. The background part is a stand-in here. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { LiveClient } from "./background/ensure.js";
import type { BotModule, Card, ToolAnswer } from "./contract.js";
import { botPaths, prepareFolders } from "./paths.js";
import { cardChat, minuteAlone, type CardChat } from "./testing/cards.js";
import { eventually } from "./testing/world.js";
import { decideInChat } from "./words.js";

const TIMES = { soonMs: 100, waitMs: 30_000, staysMs: 60_000 }, SEEN = 150;
/** For a question whose card nobody touches in time. */
const LEFT = { times: { waitMs: 300 } };
vi.setConfig({ testTimeout: 60_000 });
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const module: BotModule = { name: "m", asks: [], tools: ["market_buy", "market_answer"].map(name => ({ name, description: "A test.", readOnly: false, input: { ask: z.string().optional(), answer: z.string().optional() }, run: async () => ({ ok: true, text: "never here" }) })) };
const cardOf = (ask = "ask-1", text = "Order \"Tea\"?\nTogether: 1.00 USDC"): Card => ({ ask, text, mark: `figures of ${text}`, beside: `${text}\nIt stands on a card.`, only: false });
const words = (answer: ToolAnswer): string => answer.ok ? answer.text : answer.message;
interface Sent { name: string; args: { answer?: string; ask?: string }; session: string; cards?: string; standing?: string[]; tap?: { mark: string; ms?: number }; told?: number }

let home: string, chats: CardChat[], sent: Sent[], answers: (params: Sent) => ToolAnswer | Promise<ToolAnswer>, ends: () => void;
/** The question of this test, as the background part puts it where the client shows cards. Where a person has said yes on one, only a tap is a yes to it. */
const asked = ({ cards }: Sent, card = cardOf(), before = ""): ToolAnswer => ({ ok: true, text: `${before}${card.text}\nBring what they write.`, data: { state: "asked", ask: card.ask },
  ...(cards && { card: { ...card, beside: before + card.beside, only: cards === "tapped" } }) });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bot-cards-"));
  prepareFolders(botPaths(home));
  [chats, sent] = [[], []];
  answers = params => params.name === "market_buy" ? asked(params) : params.args.answer === "yes" && !params.tap && params.cards === "tapped" ? asked(params, cardOf(), "Nothing was sent.\n")
    : { ok: true, text: params.args.answer === "yes" ? "Ordered." : "Nothing was sent.", data: { state: params.args.answer === "yes" ? "done" : "declined", ask: params.args.ask } };
});
afterEach(async () => { for (const chat of chats) await chat.close(); rmSync(home, { recursive: true, force: true }); decideInChat(false); });

async function chat(client?: Parameters<typeof cardChat>[1], { times = {}, ...options }: { cards?: boolean; times?: Partial<typeof TIMES> } = {}): Promise<CardChat> {
  const connect = async () => {
    const closed = new Promise<void>(resolve => { ends = resolve; });
    return { closed, close() {}, call: async (method: string, params: Sent) => { if (method !== "tool.call") return {}; sent.push(params); return answers(params); } } as unknown as LiveClient;
  };
  const one = await cardChat({ paths: botPaths(home), version: "1", modules: [module], connect, times: { ...TIMES, ...times }, ...options }, client);
  chats.push(one);
  return one;
}
const remembered = (): string[] => existsSync(join(home, "cards.json")) ? (JSON.parse(readFileSync(join(home, "cards.json"), "utf8")) as { clients: string[] }).clients : [];
const taps = () => sent.filter(({ tap }) => tap);

/** A person who has said yes on a card before in this app. */
async function seen(): Promise<void> {
  const at = await chat(), first = at.tool("market_buy"), card = await at.card();
  await wait(SEEN);
  card.tap("accept");
  await first;
  expect(remembered()).toEqual(["grok"]);
}

describe("a tap on a card", () => {
  it("is asked of nobody unless cards are switched on, and the product leaves them off", async () => {
    const at = await chat(undefined, { cards: false });
    expect(words(await at.tool("market_buy"))).toBe("Order \"Tea\"?\nTogether: 1.00 USDC\nBring what they write.");
    expect(at.cards).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("cards");
    expect(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "main.ts"), "utf8")).not.toContain("cards");
  });
  it("is the person's yes, for exactly what stood there, and no model sees what binds it", async () => {
    const at = await chat(), answered = at.tool("market_buy"), card = await at.card();
    expect(card.request).toEqual({ mode: "form", message: "Order \"Tea\"?\nTogether: 1.00 USDC", requestedSchema: { type: "object", properties: {} }, _meta: { "gen_ai.conversation.id": "the conversation of this person" } });
    await wait(SEEN);
    card.tap("accept");
    const said = await answered;
    expect(words(said)).toBe("The person said yes on the card. Ordered.");
    expect(taps()).toMatchObject([{ name: "market_answer", args: { ask: "ask-1", answer: "yes" }, session: sent[0]!.session, tap: { mark: cardOf().mark, ms: expect.any(Number) } }]);
    expect(JSON.stringify(said)).not.toContain("figures of");
    expect(remembered()).toEqual(["grok"]);
    // How a client treats a card stands in the log, and no figure of it.
    expect(readFileSync(botPaths(home).log, "utf8")).toMatch(/Z chat: grok, cards: \{"form":\{\}\}\n[^]*Z chat: card ask-1: accept after \d+ ms\n$/);
    expect(sent[0]!.cards).toBe("shown");
    // From now on the background part hears that a person taps here, also from another connector.
    await (await chat()).tool("market_answer", { ask: "ask-2", answer: "no" });
    expect(sent.at(-1)).toMatchObject({ cards: "tapped" });
  });
  it.each<[string, (card: Awaited<ReturnType<CardChat["card"]>>) => Promise<void> | void]>([
    ["comes faster than anybody reads", card => card.tap("accept")],
    ["was put away", async card => { await wait(SEEN); card.tap("cancel"); }],
    ["could not be shown", card => card.fail()],
  ])("sends nothing when the card %s, and the question goes on in words", async (_name, end) => {
    await seen();
    const before = taps().length, at = await chat(), answered = at.tool("market_buy"), card = await at.card();
    await end(card);
    expect(words(await answered)).toBe("Order \"Tea\"?\nTogether: 1.00 USDC\nBring what they write.");
    expect(taps()).toHaveLength(before);
    // This connection shows none any more, and words count again.
    expect(remembered()).toEqual([]);
    await at.tool("market_buy");
    expect(at.cards).toHaveLength(1);
    expect(sent.at(-1)!.cards).toBeUndefined();
  });
  it("counts also after the call is over, once, and from then on no call waits", async () => {
    const waitMs = 6_000, at = await chat(undefined, { times: { waitMs } }), said = await at.tool("market_buy"), card = await at.card();
    expect(said).toMatchObject({ ok: true, text: "Order \"Tea\"?\nTogether: 1.00 USDC\nIt stands on a card.", data: { state: "asked", ask: "ask-1" } });
    expect(card.gone).toBe(false);
    card.tap("accept");
    await eventually(() => taps().length > 0, "the tap");
    // Nobody waits for it, so the background part tells what became of it with the next answer.
    expect(taps()).toMatchObject([{ args: { ask: "ask-1", answer: "yes" }, tap: { mark: cardOf().mark } }]);
    expect(taps()[0]!.tap!.ms).toBeUndefined();
    answers = params => asked(params, cardOf("ask-2"));
    const since = performance.now(), next = await at.tool("market_buy");
    expect(performance.now() - since).toBeLessThan(waitMs);
    expect(words(next)).toContain("It stands on a card.");
    expect(at.cards).toHaveLength(2);
  });
  it("reaches a background part that ended meanwhile, and is brought again until it is there", async () => {
    const at = await chat(undefined, LEFT);
    await at.tool("market_buy");
    ends();
    let tries = 0;
    const before = answers;
    answers = params => params.tap && ++tries < 3 ? { ok: false, error: "starting", message: "AgenC is starting.", again: "later" } : before(params);
    (await at.card()).tap("accept");
    await eventually(() => tries === 3, "the third try", 10_000);
    expect(new Set(taps().map(({ tap }) => tap!.mark)).size).toBe(1);
  });
  it("leads to a new card when the figures are others by then", async () => {
    const more = cardOf("ask-1", "Order \"Tea\"?\nTogether: 3.00 USDC"), before = answers;
    answers = params => params.tap?.mark === cardOf().mark ? { ...asked(params, more), text: "This changed." } as ToolAnswer : before(params);
    const at = await chat(), answered = at.tool("market_buy"), first = await at.card();
    await wait(SEEN);
    first.tap("accept");
    const second = await at.card();
    expect(second.text).toBe(more.text);
    await wait(SEEN);
    second.tap("accept");
    expect(words(await answered)).toMatch(/Ordered\.$/);
    expect(taps().map(({ tap }) => tap!.mark)).toEqual([cardOf().mark, more.mark]);
  });
});

describe("a no on a card", () => {
  const NOBODY = "Nobody said yes to this, so nothing was sent.", QUESTION = "Order \"Tea\"?\nTogether: 1.00 USDC\nBring what they write.";
  /** One question, and a no on its card. */
  const no = async (at: CardChat): Promise<string> => { const answered = at.tool("market_buy"), card = await at.card(); await wait(SEEN); card.tap("decline"); return words(await answered); };

  it("is nobody's word: an app can say it by itself. The question stays open and goes on in words", async () => {
    const at = await chat();
    expect(await no(at)).toBe(`${NOBODY} It can also be answered in words.\n${QUESTION}`);
    // The background part hears nothing of it, and no app is known by it.
    expect(sent.map(({ name }) => name)).toEqual(["market_buy"]);
    expect(remembered()).toEqual([]);
    expect(await no(at)).toBe(`${NOBODY} It can also be answered in words.\n${QUESTION}`);
    // Two in a row: from now on this connection has no cards.
    expect(words(await at.tool("market_buy"))).toBe(QUESTION);
    expect(at.cards).toHaveLength(2);
    expect(sent.at(-1)).not.toHaveProperty("cards");
  });
  it("takes no words back where a person has tapped, and leads to a new card when they want it after all", async () => {
    await seen();
    const at = await chat();
    expect(await no(at)).toBe(`${NOBODY} When they want it after all, call market_answer with ask ask-1 and answer show. That puts it on a new card.`);
    expect(remembered()).toEqual(["grok"]);
    // A yes in between, and the next no is the first one again.
    const answered = at.tool("market_buy"), card = await at.card();
    await wait(SEEN);
    card.tap("accept");
    expect(words(await answered)).toBe("The person said yes on the card. Ordered.");
    expect(await no(at)).toContain("That puts it on a new card.");
    expect(sent.at(-1)!.cards).toBe("tapped");
    // An app that says no to every card by itself locks nobody out.
    expect(await no(at)).toBe(`${NOBODY} It can also be answered in words.\n${QUESTION}`);
    await at.tool("market_answer", { ask: "ask-1", answer: "yes" });
    expect(sent.at(-1)).not.toHaveProperty("cards");
    expect(remembered()).toEqual(["grok"]);
    await (await chat()).tool("market_answer", { ask: "ask-2", answer: "no" });
    expect(sent.at(-1)!.cards).toBe("tapped");
  });
  it("is told to nobody when no call waits for it", async () => {
    const at = await chat(undefined, LEFT);
    await at.tool("market_buy");
    const card = await at.card();
    card.tap("decline");
    await eventually(() => /decline after/.test(readFileSync(botPaths(home).log, "utf8")), "the no");
    expect(sent.map(({ name }) => name)).toEqual(["market_buy"]);
  });
});

describe("a person who sees no card, in an app where they have tapped before", () => {
  const NO_CARD = "If no card is in sight, open this chat in the app where you tapped before.";
  const yes = (at: CardChat) => at.tool("market_answer", { ask: "ask-1", answer: "yes" }).then(words);

  it("gets to a yes in words with two of them, each after a while in which nobody touched the card, also when the connector was started again", async () => {
    await seen();
    const first = await chat(undefined, LEFT);
    await first.tool("market_buy");
    // Sooner than that nothing is gained by it, however often it is tried.
    for (let tries = 0; tries < 3; tries++) expect(await yes(first)).toBe("Nothing was sent.\nOrder \"Tea\"?\nTogether: 1.00 USDC\nIt stands on a card.");
    minuteAlone(join(home, "cards.json"));
    expect(await yes(first)).toBe(`Nothing was sent.\nOrder "Tea"?\nTogether: 1.00 USDC\nIt stands on a card. Tell them this too: ${NO_CARD}`);
    const at = await chat(undefined, LEFT);
    expect(await yes(at)).not.toContain(NO_CARD);
    expect(remembered()).toEqual(["grok"]);
    minuteAlone(join(home, "cards.json"));
    const shown = at.cards.length;
    expect(await yes(at)).toBe("From now on a yes in words counts here too. Nothing was sent.\nOrder \"Tea\"?\nTogether: 1.00 USDC\nBring what they write.");
    expect(at.cards).toHaveLength(shown);
    expect(remembered()).toEqual([]);
    expect(await yes(at)).toBe("Ordered.");
    expect(sent.at(-1)!.cards).toBe("shown");
    expect(taps()).toHaveLength(1);
  });
  it.each(["accept", "decline"] as const)("starts anew when somebody touched a card meanwhile: %s", async action => {
    await seen();
    const at = await chat(undefined, LEFT);
    await at.tool("market_buy");
    minuteAlone(join(home, "cards.json"));
    expect(await yes(at)).toContain(NO_CARD);
    minuteAlone(join(home, "cards.json"));
    at.cards.at(-1)!.tap(action);
    await eventually(() => new RegExp(`${action} after \\d+ ms\\n$`).test(readFileSync(botPaths(home).log, "utf8")), "the answer");
    expect(await yes(at)).toBe("Nothing was sent.\nOrder \"Tea\"?\nTogether: 1.00 USDC\nIt stands on a card.");
    expect(remembered()).toEqual(["grok"]);
  });
});

describe("cards in a chat", () => {
  it("stand there once for one question, the newest, and beside each other for two", async () => {
    const at = await chat(undefined, LEFT);
    await at.tool("market_buy");
    await at.tool("market_buy");
    await eventually(() => at.cards[0]!.gone, "the end of the first");
    answers = params => asked(params, cardOf("ask-2"));
    await at.tool("market_buy");
    expect(at.cards.map(({ gone }) => gone)).toEqual([true, false, false]);
    expect(taps()).toEqual([]);
  });
  it("are taken away when their question is over", async () => {
    const at = await chat(undefined, LEFT);
    await at.tool("market_buy");
    answers = params => ({ ok: true, text: "Ordered.", data: { state: "done" }, over: params.standing });
    expect(await at.tool("market_answer", { ask: "ask-1", answer: "yes" })).toMatchObject({ ok: true, text: "Ordered.", data: { state: "done" } });
    expect(sent.at(-1)!.standing).toEqual(["ask-1"]);
    await eventually(() => at.cards[0]!.gone, "the end of the card");
    await at.tool("market_answer", { ask: "ask-1", answer: "yes" });
    expect(sent.at(-1)).not.toHaveProperty("standing");
  });
  it("are for clients that show them. Every other one is served as before", async () => {
    const at = await chat({ capabilities: {} });
    expect(words(await at.tool("market_buy"))).toBe("Order \"Tea\"?\nTogether: 1.00 USDC\nBring what they write.");
    expect(sent[0]).not.toHaveProperty("cards");
    expect(existsSync(join(home, "cards.json"))).toBe(false);
  });
});
