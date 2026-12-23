import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import { openBackground, type Background } from "../background/run.js";
import type { OpenWallet } from "../background/wallet.js";
import type { Caller } from "../channel/server.js";
import { GUARD_CAPABILITIES, type Ask, type BotEvent, type BotModule, type BotPaths, type LimitsView, type Quote, type ToolAnswer } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { KEEP_WAITING } from "../words.js";
import { module as sell } from "./module.js";
import { GRACE_MS, WORD_SECS } from "./shop.js";

/** The address of this seller on the marketplace. */
const SELLER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SECRET = Buffer.alloc(32, 7).toString("base64");
const token = (units: string) => ({ lamports: units, units, mint: USDC_MINT, decimals: 6, usdCents: null });
const sol = (lamports: string) => ({ lamports, usdCents: null });
const TEA = { name: "Tea Lines", summary: "Two friendly lines about the tea you name.", price_usdc: "2.00", needs: ["The tea"], gives: ["Two lines of text"] };

interface Offer { id: string; name: string; summary: string; price: ReturnType<typeof token>; terms: object; status: string; statusText: string; wanted: boolean; retired?: true; whileAsleep?: true; listed: boolean; listing: null }

/** What the module needs of the wallet service, in memory, with its rules about who may ask what. */
function fakeWallet() {
  const on = (kinds = ["service"], work = {}, left = {}): LimitsView => ({ state: "on", endedBy: null,
    limits: { id: "lim-1", setAt: 1, until: 9e15, networkLamports: "5000000", buy: null, work: { kinds, jobs: 5, perJobCents: 100, totalCents: 500, minPayCents: 50, ...work } as never },
    left: { ms: 1e9, networkLamports: "5000000", jobs: 5, riskCents: 500, orders: 0, spendCents: 0, ...left } });
  const state = {
    enrolled: null as string | null, agents: [] as object[], offers: [] as Offer[], limits: on(), usdc: "5000000", usdcRead: false, follows: true, found: true, jobs: [] as { listing: string; status: string }[], sol: "40000000", needs: "20000000",
    earn: { state: "watching" as string, heldChosenJob: false }, said: [] as { seconds: number; offers?: string[] }[], calls: [] as string[], quotes: new Map<string, object>(),
    done: {} as Record<string, { state: string; offerId: string }>, lose: false, refuse: null as WalletClientError | null, on, kill: (_: string) => {}, changed: () => {},
  };
  let next = 0;
  const no = (code: string, message: string) => { throw new WalletClientError(code as never, message); };
  const view = (offer: Offer) => ({ ...offer, proceeds: { sellerNet: token(String(BigInt(offer.price.units) * 95n / 100n)), marketFee: token("0"), operatorFee: token("0") } });
  const save = (input: SellerOfferInput, offerId?: string) => {
    const price = token((input.price as { units: string }).units);
    let offer = state.offers.find(row => row.id === offerId);
    if (offer) {
      if ((input.terms!.deliverySecs ?? 0) < 7_200) delete offer.whileAsleep;
      Object.assign(offer, { summary: input.summary, price, terms: input.terms, wanted: true, status: "paused" });
    }
    else state.offers.push(offer = { id: `offer-${++next}`, name: input.name, summary: input.summary, price, terms: input.terms!, status: "paused", statusText: "", wanted: true, listed: false, listing: null });
    return offer;
  };
  const open: OpenWallet = async ({ onEvent }) => {
    state.changed = () => onEvent({ type: "overview" });
    let gone = false;
    let end!: (reason: string) => void;
    const down = new Promise<string>(resolve => { end = reason => { gone = true; resolve(reason); }; });
    state.kill = end;
    const run = async (role: "owner" | "agent", method: string, params: Record<string, never>, secret = false): Promise<unknown> => {
      if (gone) no("NETWORK", "The connection ended.");
      state.calls.push(`${role} ${method}`);
      if (state.refuse && method === "earn.attend") throw state.refuse;
      const free = ["overview", "owner.state", "owner.check", "owner.enroll", "owner.run", "earn.quote", "earn.operation", "polls.set", "activity.list", "market.find"];
      const ofAgent = ["earn.attend", "earn.withdraw", "limits.mine", "jobs.list"];
      const ends = role === "owner" && method === "earn.keepOnOffer" && (params as { on?: boolean }).on === false;
      if (!secret && !ends && !(role === "owner" ? free : ofAgent).includes(method)) no("NOT_ALLOWED", "This needs the owner's passphrase.");
      const p = params as never as { localOnly?: boolean; fresh?: boolean; secret: string; method: string; params: never; offer: SellerOfferInput; offerId?: string; fundingQuoteId: string; quoteId: string; seconds: number; offers?: string[]; on?: boolean };
      switch (method) {
        case "overview": if (p.fresh) state.usdcRead = true; return { capabilities: [...GUARD_CAPABILITIES, ...(state.follows ? ["attended-offers-v1"] : [])], network: "sandbox", offline: false, main: { address: "Owner" }, agents: state.agents.map(agent => ({ ...agent,
          balanceKnown: true, balance: sol(state.sol), usdcBalance: p.localOnly && !state.usdcRead ? null : token(state.usdc), held: sol("0"), earn: { ...state.earn, offers: state.offers.map(view) } })) };
        case "owner.state": return { enrolled: !!state.enrolled, waitUntil: null };
        case "owner.enroll": state.enrolled = p.secret; return { enrolled: true };
        case "owner.check": if (p.secret !== state.enrolled) no("NOT_ALLOWED", "That passphrase is not right."); return { ok: true };
        case "owner.run": if (p.secret !== state.enrolled) no("NOT_ALLOWED", "That passphrase is not right."); return run("owner", p.method, p.params, true);
        case "agents.create": state.agents.push({ id: "agent-1", address: "Bot" }); return state.agents[0];
        case "jobs.list": return { jobs: state.jobs };
        case "market.find": return { services: state.found ? state.offers.map(row => ({ listing: row.listing, provider: SELLER })) : [] };
        case "polls.set": case "activity.list": return { activity: [] };
        case "limits.mine": return state.limits;
        case "earn.quote": {
          const units = (p.offer.price as { units: string }).units;
          if (BigInt(units) < 1_000_000n) no("BAD_REQUEST", "The USDC price is below the marketplace minimum.");
          const quoteId = `fund-${++next}`, tenth = BigInt(units) / 10n, isNew = !p.offerId;
          state.quotes.set(quoteId, p.offer);
          return { quoteId, agentId: "agent-1", expiresAt: Date.now() + 300_000, offerPrice: token(units), agentBalance: sol(state.sol), requiredBalance: sol(state.needs),
            proceeds: { sellerNet: token(String(BigInt(units) * 95n / 100n)), marketFee: token(String(BigInt(units) * 5n / 100n)), operatorFee: token("0") },
            sellerFunding: { usdcDeposits: token(String(tenth > 300_000n ? tenth : 300_000n)), usdcAvailable: token(state.usdc), usdcAccountRent: sol("0"),
              listingRent: sol(isNew ? "2124375" : "0"), moderationRent: sol("932150"), setupFees: sol("115000"), registrationRent: sol("0"), lockedStake: sol("0") } };
        }
        case "earn.offer": {
          if (JSON.stringify(state.quotes.get(p.fundingQuoteId)) !== JSON.stringify(p.offer)) no("PRICE_CHANGED", "The figures changed.");
          const offer = save(p.offer, p.offerId);
          state.done[p.fundingQuoteId] = { state: "confirmed", offerId: offer.id };
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        case "earn.operation": return state.done[p.quoteId] ?? null;
        case "earn.attend": state.said.push({ seconds: p.seconds, ...(p.offers && { offers: p.offers }) }); return { until: null };
        case "earn.keepOnOffer": {
          const offer = state.offers.find(row => row.id === p.offerId)!;
          if (p.on) offer.whileAsleep = true; else delete offer.whileAsleep;
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        case "earn.withdraw": delete state.offers.find(row => row.id === p.offerId)!.whileAsleep; Object.assign(state.offers.find(row => row.id === p.offerId)!, { wanted: false, status: "paused" }); return { status: "paused" };
        case "earn.retireOffer": {
          Object.assign(state.offers.find(row => row.id === p.offerId)!, { wanted: false, retired: true, status: "paused" });
          if (state.lose) no("NETWORK", "The connection ended.");
          return {};
        }
        default: throw new Error(method);
      }
    };
    const client = (role: "owner" | "agent"): WalletClient => ({ role, agentId: role === "agent" ? "agent-1" : null, close() {},
      call: (method, params) => run(role, method, params as never) as Promise<never> });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
  };
  return { state, open };
}

/** A bot that waits: its call stays open until the test ends it. */
let waiting: (() => void)[] = [];
const work: BotModule = { name: "work", tools: [{ name: "market_work", description: "", readOnly: false, input: { action: (await import("zod")).z.string() },
  run: () => new Promise<ToolAnswer>(resolve => { waiting.push(() => resolve({ ok: true, text: "Nothing yet." })); }) }] };

const caller: Caller = { id: 1, role: "owner", signal: new AbortController().signal };
let paths: BotPaths, wallet: ReturnType<typeof fakeWallet>, background: Background, shift = 0, lines: string[] = [];
const now = () => Date.now() + shift;
const ask = <T = never>(method: string, params: object = {}) => background.handle(caller, method as never, params as never) as Promise<T>;
const tool = (args: object, name = "market_sell") => ask<ToolAnswer & { ok: true }>("tool.call", { name, args, call: "c1", session: "s1" });
const open = async () => { background = openBackground({ paths, network: "sandbox", version: "1", open: wallet.open, enroll: true, modules: [sell, work], quickMs: 20, slowMs: 50, now, log: line => lines.push(line) }); await background.opened; };
const askId = (answer: ToolAnswer) => answer.data!.ask as string;
const yes = async (id: string, secret = SECRET) => {
  const { quote } = await ask<{ quote: Quote }>("asks.quote", { id });
  return ask<{ ask: Ask; changed: boolean }>("asks.approve", { id, quoteId: quote.quoteId, secret });
};
const events = async () => (await ask<{ events: BotEvent[] }>("events.since", { seq: 0 })).events;

beforeEach(async () => {
  paths = botPaths(mkdtempSync(join(tmpdir(), "bot-sell-")));
  prepareFolders(paths);
  wallet = fakeWallet();
  shift = 0;
  lines = [];
  await open();
  await ask("owner.enroll", { secret: SECRET });
});
afterEach(async () => { waiting.forEach(end => end()); waiting = []; await background.stop(); rmSync(paths.home, { recursive: true, force: true }); });

describe("offering a service", () => {
  it("shows a list where it wants one, because a model sends a single string otherwise", () => {
    const { needs, gives } = sell.tools[0]!.input as Record<string, { description?: string }>;
    for (const field of [needs, gives]) expect(field!.description).toMatch(/^A list of short lines: .*, for example \["[^"]+"\]\.$/);
  });
  it("asks the owner with every figure, and only the passphrase puts it on its way", async () => {
    const answer = await tool({ action: "offer", ...TEA, category: "writing", reason: "You asked me to sell tea lines." });
    expect(answer).toMatchObject({ ok: true, data: { service: "Tea Lines", state: "asked" } });
    expect(answer.text).toContain("for 2.00 USDC, delivered within 1 hour, is proposed. Putting it on offer costs 0.003171525 SOL once. Each order brings the bot's wallet 1.90 USDC, the marketplace keeps 0.10 USDC. For each order the bot's wallet puts down 0.30 USDC and gets it back when it delivers.");
    expect(wallet.state.offers).toEqual([]);
    const id = askId(answer);
    const { quote, ask: row, changed } = await ask<{ quote: Quote; ask: Ask; changed: boolean }>("asks.quote", { id });
    expect(row).toMatchObject({ kind: "offer", title: 'Offer "Tea Lines"', reason: "You asked me to sell tea lines." });
    expect(changed).toBe(false);
    expect(quote).toMatchObject({ heading: 'Offer the service "Tea Lines"', total: "0.003171525 SOL", costs: [{ asset: "SOL", units: "3171525" }], paidBy: "bot",
      warning: "Everybody can read the text below and order this service.",
      textBy: "bot", text: "Tea Lines\nTwo friendly lines about the tea you name.\nThe buyer sends:\n- The tea\nThe buyer gets:\n- Two lines of text" });
    expect(quote.lines).toEqual([
      { label: "Buyers pay", value: "2.00 USDC for each order" },
      { label: "The bot gets", value: "1.90 USDC, after 0.10 USDC for the marketplace" },
      { label: "Category", value: "writing, cannot change later" },
      { label: "Time to deliver", value: "1 hour, counted from the order" },
      { label: "On offer", value: "only while a bot waits for orders" },
      { label: "Orders", value: "up to 3 open, done one by one" },
      { label: "On and off", value: "up to 0.000055 SOL for the network each time" },
      { label: "Deposit", value: "0.30 USDC for each order, back with the delivery" },
      { label: "Paid now", value: "0.003171525 SOL, does not come back" },
      { label: "Kept ready", value: "0.016828475 SOL in the bot's wallet for its orders" },
      { label: "Bot's wallet", value: "5.00 USDC and 0.04 SOL" },
    ]);
    await expect(ask("asks.approve", { id, quoteId: quote.quoteId, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(wallet.state.offers).toEqual([]);
    expect(await yes(id)).toMatchObject({ changed: false, ask: { state: "done", outcome: "The service is on offer only while your bot waits for orders.", next: "Write to your bot now: Wait for orders." } });
    expect(wallet.state.offers).toMatchObject([{ name: "Tea Lines", price: { units: "2000000" }, terms: { maxOpenJobs: 3, deliverySecs: 3600, inputs: ["The tea"], outputs: ["Two lines of text"] } }]);
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. No bot waits for orders. It is on offer again when a bot starts waiting.\n' + KEEP_WAITING);
  });

  it.each([
    [{ name: "" }, "Give the service a name."],
    [{ name: "A name that is far too long for the marketplace" }, "Use a shorter name: up to 32 letters."],
    [{ summary: " " }, "Say in a sentence what the buyer gets."],
    [{ summary: "x".repeat(281) }, "Use a shorter summary: up to 280 letters."],
    [{ price_usdc: "free" }, "Give a positive USDC price with up to six decimal places."],
    [{ price_usdc: undefined }, "Give the price per order in USDC, for example \"2.00\"."],
    [{ price_usdc: "0.50" }, "The USDC price is below the marketplace minimum."],
    [{ delivery_hours: 25 }, "Set the time to deliver to 1 to 24 full hours."],
    [{ needs: [] }, "Say what the buyer has to send (needs) and what the buyer gets (gives), one short line each."],
    [{ gives: ["x".repeat(161)] }, "Use up to eight inputs and eight outputs, each one line of up to 160 characters."],
  ])("refuses %j before the owner is asked", async (wrong, message) => {
    expect(await tool({ action: "offer", ...TEA, ...wrong })).toMatchObject({ ok: false, error: "bad_input", message, again: "now" });
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks).toEqual([]);
  });

  it("says what the bot's wallet lacks, and takes no yes before it is there", async () => {
    Object.assign(wallet.state, { usdc: "100000", sol: "15000000" });
    const answer = await tool({ action: "offer", ...TEA });
    expect(answer.text).toContain("The bot's wallet needs 0.20 USDC and 0.005 SOL more for this. The AgenC screen shows where to send it.");
    const id = askId(answer);
    await expect(ask("asks.quote", { id })).rejects.toMatchObject({ error: "low_money" });
    Object.assign(wallet.state, { usdc: "300000", sol: "20000000" });
    expect(await yes(id)).toMatchObject({ ask: { state: "done" } });
  });

  it("shows the owner only the newest proposal for a name, and respects a no for a day", async () => {
    const first = askId(await tool({ action: "offer", ...TEA }));
    expect(askId(await tool({ action: "offer", ...TEA }))).toBe(first);
    const second = askId(await tool({ action: "offer", ...TEA, price_usdc: "3.00" }));
    expect(second).not.toBe(first);
    const { asks } = await ask<{ asks: Ask[] }>("asks.list");
    expect(asks.map(({ id, state }) => [id, state])).toEqual([[second, "open"], [first, "gone"]]);
    await ask("asks.quote", { id: second });
    await ask("asks.decline", { id: second });
    expect(wallet.state.offers).toEqual([]);
    expect(await tool({ action: "offer", ...TEA, price_usdc: "3.00" })).toMatchObject({ ok: false, error: "declined" });
    expect(await tool({ action: "offer", ...TEA, price_usdc: "4.00" })).toMatchObject({ ok: true });
  });

  it("looks up a yes whose answer was lost, and never sends it twice", async () => {
    const id = askId(await tool({ action: "offer", ...TEA }));
    wallet.state.lose = true;
    expect(await yes(id)).toMatchObject({ ask: { state: "unknown" } });
    expect(await tool({ action: "offer", ...TEA })).toMatchObject({ ok: false });
    await vi.waitFor(async () => expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ id, state: "done" }));
    expect(wallet.state.offers).toHaveLength(1);
    expect(wallet.state.calls.filter(call => call === "owner earn.offer")).toHaveLength(1);
  });

  it("says that nothing was sent when the wallet service has no trace of it after the quote ended", async () => {
    const id = askId(await tool({ action: "offer", ...TEA }));
    wallet.state.lose = true;
    await yes(id);
    wallet.state.done = {};
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ state: "unknown" });
    shift = 8 * 60_000;
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks[0]).toMatchObject({ state: "failed", outcome: "It did not go through. Nothing was sent." });
  });
});

describe("a service that exists", () => {
  const live = () => Object.assign(wallet.state.offers[0]!, { status: "live", listed: true });
  let service = "";
  beforeEach(async () => {
    await yes(askId(await tool({ action: "offer", ...TEA })));
    live();
    service = ((await tool({ action: "list" })).data as { services: { service: string }[] }).services[0]!.service;
    expect(service).toMatch(/^service-[0-9a-f]{8}$/);
  });

  it("does not resolve a retired service ID to the name of another service", async () => {
    await yes(askId(await tool({ action: "retire", service })));
    expect(wallet.state.offers[0]?.retired).toBe(true);
    await yes(askId(await tool({ action: "offer", ...TEA, name: service })));
    expect(wallet.state.offers[1]?.wanted).toBe(true);
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "retired" } });
    expect(wallet.state.offers[1]?.wanted).toBe(true);
  });

  it("means the service that is there when one that was taken off for good had the same name", async () => {
    await yes(askId(await tool({ action: "retire", service })));
    await yes(askId(await tool({ action: "offer", ...TEA })));
    expect(await tool({ action: "pause", service: TEA.name })).toMatchObject({ ok: true, data: { state: "paused" } });
    expect(wallet.state.offers[1]).toMatchObject({ name: TEA.name, wanted: false });
    // The old one is still found by its short name.
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "retired" } });
  });

  it("takes a field that is sent empty for one that names nothing", async () => {
    expect(await tool({ action: "list", service: "", name: "" })).toMatchObject({ ok: true, data: { services: [{ service }] } });
    expect(await tool({ action: "pause", service: "", name: "" })).toMatchObject({ ok: true, data: { service, state: "paused" } });
  });

  it("does not pause the only service when the person named a different one", async () => {
    const reply = await tool({ action: "pause", name: "Ink Lines" });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
    expect(reply).toMatchObject({ok:false});
  });

  it("reads only the service requested and does not start a search for it", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Ink Lines" })));
    const result = await tool({ action: "list", service });
    expect(result.data).toMatchObject({ services: [{ service, name: TEA.name }] });
    expect(result.text).not.toContain("action next");
    expect(result.text).not.toContain("Ink Lines");
    expect(await tool({ action: "list", service: "missing" })).toMatchObject({ ok: false });
    expect(await tool({ action: "pause", service: "Ink Lines" })).toMatchObject({ ok: true, data: { state: "paused" } });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
  });

  it("refuses contradictory targets before a change, pause or new offer", async () => {
    for (const action of ["resume", "pause", "retire", "change", "offer"])
      expect(await tool({ action, ...TEA, name: "Ink Lines", service })).toMatchObject({ ok: false, error: "bad_input" });
    expect(wallet.state.offers[0]?.wanted).toBe(true);
  });

  it.each(["", "  "])("treats a blank name as omitted when changing a service by ID (%j)", async name => {
    const answer = await tool({ action: "change", service, name, price_usdc: "4.50" });
    expect(answer).toMatchObject({ ok: true, data: { service } });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote.heading).toBe('Change the service "Tea Lines"');
  });

  it("is changed only with a yes that shows what changes, and keeps its name", async () => {
    expect(await tool({ action: "change", service, name: "Coffee Lines" })).toMatchObject({ ok: false, message: expect.stringContaining("cannot change") });
    expect(await tool({ action: "change", service })).toMatchObject({ ok: false, message: expect.stringContaining("Nothing would change") });
    const answer = await tool({ action: "change", service: "tea lines", price_usdc: "4.50", summary: "Three lines about the tea you name." });
    expect(answer.text).toContain("Until the yes the service stays as it is.");
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote).toMatchObject({ heading: 'Change the service "Tea Lines"' });
    expect(quote.lines.slice(0, 2)).toEqual([{ label: "Price", value: "4.50 USDC (was 2.00 USDC)" }, { label: "Text", value: "New words, checked again by the marketplace. See below." }]);
    expect(wallet.state.offers[0]!.price.units).toBe("2000000");
    await yes(askId(answer));
    expect(wallet.state.offers).toMatchObject([{ id: wallet.state.offers[0]!.id, price: { units: "4500000" }, summary: "Three lines about the tea you name." }]);
  });

  it("keeps the one place it had before several orders could be open, until the owner says yes to three", async () => {
    const offer = wallet.state.offers[0]!;
    offer.terms = { ...offer.terms, maxOpenJobs: 1 } as object;
    const list = await tool({ action: "list" });
    expect(list.text).toContain('"Tea Lines" for 2.00 USDC is on offer. It takes one order at a time. A change of its terms lets 3 be open, with the person\'s yes: action change.');
    expect(list.data).toMatchObject({ services: [{ orders_at_a_time: 1 }] });
    // Also with nothing else that is new, and in every other request about it the owner reads what it has and what it gets.
    for (const more of [{}, { price_usdc: "2.50" }]) {
      const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(await tool({ action: "change", ...more })) });
      expect(quote.lines).toContainEqual({ label: "Orders", value: "up to 3 open, done one by one (was one at a time)" });
      expect(offer.terms).toMatchObject({ maxOpenJobs: 1 });
    }
    await tool({ action: "pause" });
    const back = await ask<{ quote: Quote }>("asks.quote", { id: askId(await tool({ action: "resume" })) });
    expect(back.quote.lines[0]).toEqual({ label: "Orders", value: "up to 3 open, done one by one (was one at a time)" });
    expect(offer.terms).toMatchObject({ maxOpenJobs: 1 });
    await yes(askId(await tool({ action: "resume" })));
    live();
    expect(offer.terms).toMatchObject({ maxOpenJobs: 3 });
    expect((await tool({ action: "list" })).text).not.toContain("one order at a time");
  });

  it("is paused at once without the owner, and put back only with a yes", async () => {
    expect(await tool({ action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "paused" }, text: expect.stringContaining("is off offer now. An order that came before still has to be done") });
    expect(wallet.state.offers[0]).toMatchObject({ wanted: false });
    const back = await tool({ action: "resume", service });
    expect(back).toMatchObject({ ok: true, data: { state: "asked" } });
    expect((await ask<{ quote: Quote }>("asks.quote", { id: askId(back) })).quote.heading).toBe('Put the service "Tea Lines" back on offer');
    expect(wallet.state.offers[0]).toMatchObject({ wanted: false });
    await yes(askId(back));
    expect(wallet.state.offers[0]).toMatchObject({ wanted: true });
    expect(await tool({ action: "resume", service })).toMatchObject({ ok: true, text: expect.stringContaining("is not paused") });
  });

  it("is taken off for good only with a yes, also when the answer was lost", async () => {
    const answer = await tool({ action: "retire" });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote).toMatchObject({ heading: 'Take the service "Tea Lines" off for good', total: "up to 0.00011 SOL", costs: [{ asset: "SOL", units: "110000" }] });
    wallet.state.lose = true;
    expect(await yes(askId(answer))).toMatchObject({ ask: { state: "unknown" } });
    await vi.waitFor(async () => expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.kind === "retire_service")).toMatchObject({ state: "done", outcome: "It is off the marketplace for good." }));
    wallet.state.lose = false;
    expect((await tool({ action: "list" })).text).toBe("The bot offers no service yet. Use action offer to propose one.");
    expect(await tool({ action: "change", service, price_usdc: "9.00" })).toMatchObject({ ok: false, error: "gone" });
    expect(await tool({ action: "offer", ...TEA })).toMatchObject({ ok: true });
  });

  it("tells once that it is on offer and once about a problem, and writes down every change", async () => {
    await background.tick();
    expect((await tool({ action: "list" })).notices).toMatchObject([
      { kind: "attention", text: 'The service "Tea Lines" for 2.00 USDC is on offer for the first time. It is there only while a bot waits for orders.' }]);
    Object.assign(wallet.state.offers[0]!, { status: "problem", statusText: "The marketplace refused this service's description, so it is not on offer." });
    await background.tick();
    await background.tick();
    const said = (await tool({ action: "list" })).notices!.filter(row => row.text.includes("refused"));
    expect(said).toMatchObject([{ text: 'The service "Tea Lines" is not on offer. The marketplace refused this service\'s description, so it is not on offer.' }]);
    const states = (await events()).filter(event => event.type === "service").map(event => event.state);
    expect(states.slice(-2)).toEqual(["live", "problem"]);
  });
});

describe("a service that stays on offer while the computer sleeps", () => {
  const LONG = { ...TEA, delivery_hours: 2 };
  const stored = () => wallet.state.offers[0]!;
  const live = () => Object.assign(stored(), { status: "live", listed: true });
  const owned = () => wallet.state.calls.filter(call => /^owner earn\.(offer|keepOnOffer)$/.test(call));

  it("is chosen by the owner, who reads what it means, and the bot hears about the routine", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG })));
    live();
    expect((await tool({ action: "list" })).text).toContain(KEEP_WAITING);
    // Nobody can close the door during a sleep, so it has one place: another term of the service, which costs its fee.
    const first = await tool({ action: "change", stays_on: true });
    expect(first.text).toContain("It would stay on offer while this computer sleeps, and an order then waits until you look. That needs a routine. The change costs ");
    const { quote: change } = await ask<{ quote: Quote }>("asks.quote", { id: askId(first) });
    expect(change.lines[0]).toEqual({ label: "Orders", value: "one at a time (was up to 3 open, done one by one)" });
    await yes(askId(first));
    live();
    expect(stored()).toMatchObject({ whileAsleep: true, terms: { maxOpenJobs: 1 } });
    await tool({ action: "change", stays_on: false });
    expect(stored().whileAsleep).toBeUndefined();

    // Once it has one place, staying on offer is a choice and nothing else.
    const answer = await tool({ action: "change", stays_on: true });
    expect(answer.text).toContain("That needs a routine. The change costs nothing.");
    const { quote, changed } = await ask<{ quote: Quote; changed: boolean }>("asks.quote", { id: askId(answer) });
    expect(changed).toBe(false);
    expect(quote).toMatchObject({ heading: 'Keep the service "Tea Lines" on offer while the computer sleeps', total: "nothing", costs: [], paidBy: "nobody", textBy: "bot", lines: [
        { label: "Buyers pay", value: "2.00 USDC for each order" },
        { label: "Time to deliver", value: "2 hours, counted from the order" },
        { label: "On offer", value: "always" },
        { label: "While asleep", value: "Stays on offer while the computer sleeps. An order then waits until your bot looks. That needs a routine in Grok." },
        { label: "Orders", value: "one at a time" },
      ] });
    expect(stored().whileAsleep).toBeUndefined();
    const calls = owned().length;
    expect((await yes(askId(answer))).ask).toMatchObject({ state: "done",
      outcome: "The service stays on offer, also while the computer sleeps.", next: "Write to your bot now: Set up the routines for my orders." });
    // Nothing but the choice went to the wallet service.
    expect(owned().slice(calls)).toEqual(["owner earn.keepOnOffer"]);
    // Both routines, ready to copy, once as a notice and always in the list. The address of the page is whole.
    const watch = { when: `Watch the web page https://api.agenc.ag/api/explorer/listings?provider=${SELLER}`,
      then: 'When totalHires of "Tea Lines" goes up: ask AgenC Market for market_status with routine true, do the order it names and hand it in. When it names none, start no job.' };
    const byTime = { when: "Every 2 hours", then: "Ask AgenC Market for market_status with routine true. Go on with work in hand, or do the order it names and hand it in. When it names none, start no job. Say nothing when nothing changed." };
    const list = await tool({ action: "list" });
    expect(list.text).toBe('"Tea Lines" for 2.00 USDC is on offer, also while the computer sleeps. An order waits until you look. That needs routines: when the person has none for it yet, ' +
      "propose the ones in data.routines once.\nNobody has looked for orders since AgenC was started.");
    expect(list.data).toMatchObject({ services: [{ stays_on: true }], routines: [watch, byTime] });
    const told = [...answer.notices ?? [], ...list.notices ?? []].filter(row => row.id.includes(":routines:"));
    expect(told).toMatchObject([{ kind: "attention", text: `"Tea Lines" stays on offer while this computer sleeps. Propose these routines to the person, and set them up after their yes. 1. ${watch.when}. ${watch.then} 2. ${byTime.when}. ${byTime.then}` }]);
    void tool({ action: "next" }, "market_work");
    await vi.waitFor(async () => expect((await tool({ action: "list" })).text).toMatch(/\nSomebody looked for orders last: Dec \d+, \d\d:\d\d UTC\.$|\nSomebody looked for orders last: [A-Z][a-z]+ \d+, \d\d:\d\d UTC\.$/));
  }, 30_000);

  it.each([{ stays_on: true }, {}])("says what becomes of an order that came while the limits ended, once it was on offer: %j", async choice => {
    await yes(askId(await tool({ action: "offer", ...LONG, ...choice })));
    Object.assign(stored(), { status: "paused" });
    wallet.state.limits = { ...wallet.state.on(), state: "ended", endedBy: "time" };
    const over = "The limits are used up or over, so no order can be taken.";
    expect((await tool({ action: "list" })).text).toBe(`"Tea Lines" for 2.00 USDC is off offer for now. ${over}${choice.stays_on ? "\nNobody has looked for orders since AgenC was started." : ""}`);
    Object.assign(stored(), { listed: true, listing: "Tea" });
    expect((await tool({ action: "list" })).text).toContain(`${over} An order that came meanwhile is not taken. ` +
      "It can be, once that is put right. Else its buyer gets the price back when its time is over.");
  }, 30_000);

  it("proposes the one by time more often when the page of the seller is not known", async () => {
    wallet.state.found = false;
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    live();
    expect((await tool({ action: "list" })).data).toMatchObject({ routines: [{ when: "Every 30 minutes" }] });
  }, 30_000);

  it("comes with other terms in one yes, also in the first one", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, delivery_hours: 4, stays_on: true })));
    expect(stored()).toMatchObject({ whileAsleep: true, terms: { deliverySecs: 14_400 } });
    await tool({ action: "change", stays_on: false });
    const answer = await tool({ action: "change", delivery_hours: 24, price_usdc: "3.00", stays_on: true });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(answer) });
    expect(quote.lines.map(row => row.label)).toEqual(["Price", "Time to deliver", "Buyers pay", "The bot gets", "On offer", "While asleep", "Orders", "On and off", "Deposit", "Paid now", "Kept ready", "Bot's wallet"]);
    await yes(askId(answer));
    expect(stored()).toMatchObject({ whileAsleep: true, price: { units: "3000000" }, terms: { deliverySecs: 86_400 } });
  }, 30_000);

  it("needs two hours to deliver, and is for one service at a time", async () => {
    expect(await tool({ action: "offer", ...TEA, stays_on: true })).toMatchObject({ ok: false, error: "bad_input", again: "now",
      message: "A service that stays on offer while this computer sleeps needs delivery_hours of 2 or more." });
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    expect(await tool({ action: "offer", ...LONG, name: "Ink Lines", stays_on: true })).toMatchObject({ ok: false, error: "bad_input",
      message: 'Only one service can stay on offer while this computer sleeps, and "Tea Lines" for 2.00 USDC does. Leave that service as it is unless the person asks to change it.' });
  }, 30_000);

  it("is ended at once without the owner, and by a shorter time to deliver, which the owner reads", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    live();
    const price = await tool({ action: "change", price_usdc: "2.50" });
    expect((await yes(askId(price))).ask.outcome).toContain("stays on offer, also while the computer sleeps");
    const short = await tool({ action: "change", delivery_hours: 1 });
    const { quote } = await ask<{ quote: Quote }>("asks.quote", { id: askId(short) });
    expect(quote.lines.at(-1)).toEqual({ label: "While asleep", value: "Not on offer any more while the computer sleeps. That needs at least 2 hours to deliver." });
    expect((await yes(askId(short))).ask.outcome).toContain("on offer only while your bot waits");
    expect(stored().whileAsleep).toBeUndefined();
    await yes(askId(await tool({ action: "change", delivery_hours: 3, stays_on: true })));
    const calls = (await ask<{ asks: Ask[] }>("asks.list")).asks.length;
    expect(await tool({ action: "change", stays_on: false })).toMatchObject({ ok: true, text: expect.stringContaining("does not stay on offer any more while this computer sleeps.") });
    expect(stored().whileAsleep).toBeUndefined();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks).toHaveLength(calls);
  }, 30_000);

  it.each([
    ["the wallet service has it", true, "done", "The service stays on offer, also while the computer sleeps."],
    ["it has not", false, "failed", "It did not go through. Nothing was sent."],
  ] as const)("is looked up when the answer to the yes was lost: %s", async (_, landed, state, outcome) => {
    await yes(askId(await tool({ action: "offer", ...LONG, stays_on: true })));
    await tool({ action: "change", stays_on: false });
    const id = askId(await tool({ action: "change", stays_on: true }));
    wallet.state.lose = true;
    expect((await yes(id)).ask).toMatchObject({ state: "unknown" });
    if (!landed) delete stored().whileAsleep;
    const calls = owned().length;
    await background.tick();
    shift = 8 * 60_000;
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.id === id)).toMatchObject({ state, outcome: expect.stringContaining(outcome) });
    expect(owned()).toHaveLength(calls);
  }, 30_000);

  it("says which half of a yes went through when it was cut off between the terms and the choice", async () => {
    await yes(askId(await tool({ action: "offer", ...LONG })));
    const id = askId(await tool({ action: "change", stays_on: true, price_usdc: "3.00" }));
    wallet.state.lose = true;
    expect((await yes(id)).ask).toMatchObject({ state: "unknown" });
    await background.tick();
    expect((await ask<{ asks: Ask[] }>("asks.list")).asks.find(row => row.id === id)).toMatchObject({ state: "failed",
      outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." });
    expect(stored()).toMatchObject({ price: { units: "3000000" } });
    expect(stored().whileAsleep).toBeUndefined();
  }, 30_000);
});

describe("who is here", () => {
  const next = () => tool({ action: "next" }, "market_work");
  const words = () => wallet.state.said.map(({ seconds, offers }) => seconds ? [seconds, offers?.length] : 0);
  const beats = (count: number) => new Promise(resolve => setTimeout(resolve, count * 1_000 + 150));
  beforeEach(async () => {
    await yes(askId(await tool({ action: "offer", ...TEA })));
    Object.assign(wallet.state.offers[0]!, { status: "live", listed: true });
  });

  it("keeps a service on offer while a bot waits, a little longer between two calls, and takes it off after the last", async () => {
    await beats(1);
    expect(words()).toEqual([]);
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    shift += 19_000;
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1], [WORD_SECS, 1]]), { timeout: 3_000 });
    waiting.splice(0).forEach(end => end());
    await beats(1);
    expect(words()).toHaveLength(2);
    // The next call comes in time: nothing changes on the marketplace.
    shift += GRACE_MS - 3_000;
    void next();
    await beats(1);
    expect(words()).not.toContain(0);
    waiting.splice(0).forEach(end => end());
    await beats(1);
    expect(words()).not.toContain(0);
    shift += GRACE_MS;
    await vi.waitFor(() => expect(words().at(-1)).toBe(0), { timeout: 3_000 });
  }, 15_000);

  it("does not take a call left over from before a sleep for a bot that waits", async () => {
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    shift += 3 * 3_600_000;
    await background.woke(3 * 3_600_000);
    expect(words().at(-1)).toBe(0);
    await beats(2);
    expect(words().at(-1)).toBe(0);
  }, 15_000);

  it.each([
    ["no limits", () => { wallet.state.limits = { limits: null, state: "off", endedBy: null, left: null }; }, "No limits are set, so the bot may not take orders alone."],
    ["limits that ended", () => { wallet.state.limits = { ...wallet.state.on(), state: "ended", endedBy: "time" }; }, "The limits are used up or over, so no order can be taken."],
    ["limits without orders for services", () => { wallet.state.limits = wallet.state.on(["text"]); }, "The limits do not include orders for the bot's own services."],
    ["no job left", () => { wallet.state.limits = wallet.state.on(["service"], {}, { jobs: 0 }); }, "The number of jobs in the limits is used up."],
    ["too little risk left", () => { wallet.state.limits = wallet.state.on(["service"], {}, { riskCents: 29 }); }, "The deposit for an order is above the limits."],
    ["too little network cost left", () => { wallet.state.limits = wallet.state.on(["service"], { minPayCents: 9_999 }, { networkLamports: "49999" }); }, "The network cost in the limits is nearly used up."],
    ["too little USDC", () => { wallet.state.usdc = "299999"; }, "The bot's wallet has too little USDC for the deposit of an order. The AgenC screen shows where to send it."],
    ["a job in hand", () => { wallet.state.earn.heldChosenJob = true; }, "The bot has a job in hand and takes the next order after it."],
  ])("offers nothing it could not take: %s", async (_, set, text) => {
    set();
    Object.assign(wallet.state.offers[0]!, { status: "paused" });
    void next();
    await beats(2);
    expect(words()).toEqual([]);
    expect((await tool({ action: "list" })).text).toBe(`"Tea Lines" for 2.00 USDC is off offer for now. ${text}`);
  }, 10_000);

  it("has words of its own while a service is on its way back, not those for AgenC Desktop", async () => {
    Object.assign(wallet.state.offers[0]!, { status: "paused", statusText: "The agent is not looking for jobs. Switch taking jobs off and on again to restart it." });
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. It goes on offer by itself as soon as AgenC can take orders. That can take a minute.\n' + KEEP_WAITING);
  }, 10_000);

  it("goes on taking orders while buyers look at the last ones, and says when every place is taken", async () => {
    const offer = Object.assign(wallet.state.offers[0]!, { listing: "Tea" as never });
    // The wallet service calls it working until the last buyer has paid.
    wallet.state.earn.state = "working";
    wallet.state.jobs = [{ listing: "Tea", status: "delivered" }, { listing: "Tea", status: "paid" }, { listing: "Ink", status: "delivered" }];
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    expect((await tool({ action: "list" })).text).toContain(KEEP_WAITING);
    wallet.state.jobs = [...wallet.state.jobs, { listing: "Tea", status: "in_review" }, { listing: "Tea", status: "working" }];
    const list = await tool({ action: "list" });
    expect(list.text).toBe('"Tea Lines" for 2.00 USDC is on offer. All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.');
    expect(list.data).toMatchObject({ services: [{ full: true }] });
    expect(offer.status).toBe("live");
    // Also right after the last delivery, when it is not back on offer yet: a bot that is sent to wait would wait for nothing.
    offer.status = "paused";
    expect((await tool({ action: "list" })).text).toBe('"Tea Lines" for 2.00 USDC is off offer for now. All 3 orders it takes at a time are open. A new buyer can order only after one of them is paid, so waiting brings nothing until then.');
    // And in the seconds until the marketplace has taken it off, once the limits let the bot take nothing more.
    offer.status = "live";
    wallet.state.limits.left!.jobs = 0;
    const over = await tool({ action: "list" });
    expect(over.text).toBe('"Tea Lines" for 2.00 USDC is on offer. The number of jobs in the limits is used up. An order that came meanwhile is not taken. It can be, once that is put right. Else its buyer gets the price back when its time is over.');
    expect(over.data).toMatchObject({ services: [{ why: "limits" }] });
  }, 10_000);

  it("offers only the services it could take, and none that was paused", async () => {
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Dear Lines", price_usdc: "50.00" })));
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Off Lines" })));
    await tool({ action: "pause", service: "Off Lines" });
    void next();
    // A tenth of 50.00 USDC is above the 1.00 USDC the owner allows at risk for one job.
    await vi.waitFor(() => expect(wallet.state.said).toEqual([{ seconds: WORD_SECS, offers: [wallet.state.offers[0]!.id] }]), { timeout: 3_000 });
  }, 10_000);

  it("follows at once when a service is approved or the limits change, and says nothing twice", async () => {
    void next();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 3_000 });
    await yes(askId(await tool({ action: "offer", ...TEA, name: "Dear Lines" })));
    wallet.state.changed();
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1], [WORD_SECS, 2]]), { timeout: 3_000 });
    wallet.state.changed();
    await beats(2);
    expect(words()).toHaveLength(2);
    wallet.state.limits = { limits: null, state: "off", endedBy: null, left: null };
    wallet.state.changed();
    await vi.waitFor(() => expect(words().at(-1)).toBe(0), { timeout: 3_000 });
  }, 15_000);

  it("waits a little after a refusal, and goes on after the wallet service was started again", async () => {
    wallet.state.refuse = new WalletClientError("BUSY", "Busy for a moment. Try again.");
    void next();
    await beats(3);
    expect(wallet.state.calls.filter(call => call === "agent earn.attend").length).toBe(1);
    wallet.state.refuse = null;
    wallet.state.kill("killed");
    // A new wallet service has nobody here until it is told.
    await vi.waitFor(() => expect(words()).toEqual([[WORD_SECS, 1]]), { timeout: 9_000 });
  }, 20_000);

  it("says nothing to a wallet service that keeps its services on offer by itself, also not after a sleep", async () => {
    wallet.state.follows = false;
    void next();
    await beats(2);
    shift += 3 * 3_600_000;
    await background.woke(3 * 3_600_000);
    expect(wallet.state.calls).not.toContain("agent earn.attend");
    expect(lines.filter(line => /sell|services:/.test(line))).toEqual([]);
  }, 10_000);
});
