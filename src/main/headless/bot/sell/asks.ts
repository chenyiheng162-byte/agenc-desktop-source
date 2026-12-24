/** The three decisions about a service that only the owner takes: offer it, change it or put it back, take it off for good. */
import type { EarnFundingQuote } from "../../../../vendor/agenc-wallet/types.js";
import { nothingSent } from "../background/asks.js";
import { BotFailure, type Ask, type AskEnd, type AskHandler, type BotContext, type LimitsInput, type OwnerRun, type Quote } from "../contract.js";
import { sol, words } from "../money.js";
import { ordersWords, sameLimits, saveLimits } from "../owner/limits.js";
import { routineAgreed } from "../routine.js";
import { KEEP_WAITING, quoted } from "../words.js";
import { BY_BOT, MOST_FEE, serviceQuote } from "./figures.js";
import { asleepDecision, ASLEEP_WHEN, every, isOnlySleep, LEAST_HOURS, routinesFor, routineWords, sleepQuote, stays, whileAsleep } from "./asleep.js";
import { ofOwner, readOwn, type Own, type Service } from "./services.js";
import { missingLimits } from "./shop.js";
import { depositFor, fingerprint, offerOf, publicText, sameTerms, type ServiceTerms } from "./terms.js";

/**
 * What a yes is for beside the terms. In the chat one wish is one question, so that has everything that is missing for the
 * service to be on offer and for its orders to be taken. On the AgenC screen the limits have a page of their own.
 */
export interface Along {
  /** It stays on offer while the computer sleeps (asleep.ts). */
  asleep?: true;
  /** The offer ID of the service that does so until then: only one can. */
  instead?: string;
  limits?: LimitsInput;
}
export interface OfferData extends Along { terms: ServiceTerms }
export interface ChangeData extends Along { offerId: string; terms: ServiceTerms; before: ServiceTerms; back: boolean }
export interface RetireData { offerId: string; name: string }

/** The owner is the one who can wake the bot: without a word in the chat nobody waits, and the service stays off offer. */
export const LIVE_WHEN = { outcome: "The service is on offer only while your bot waits for orders.", next: "Write to your bot now: Wait for orders." };

/** The wallet service's figures for these terms. It checks every rule of the marketplace on the way and sends nothing. */
export function askFigures(ctx: BotContext, terms: ServiceTerms, setupId: string, offerId?: string): Promise<EarnFundingQuote> {
  return ctx.reader.call("earn.quote", { agentId: ctx.agentId, offer: offerOf(terms, setupId), ...(offerId && { offerId }) });
}

/** One service at a time stays on offer during a sleep. */
export const sleeper = (own: Own, offerId?: string) => own.services.find(row => row.asleep && row.offerId !== offerId);
const AGAIN = " Nothing was sent. Call market_sell once more with the same fields, that gives a new question.";
/** A yes is for what the question said beside the terms, and for nothing else. Null: that is still what is missing. */
async function outdated(ctx: BotContext, own: Own, { terms, asleep, instead, limits }: OfferData, offerId?: string): Promise<{ gone: string } | null> {
  const other = asleep && sleeper(own, offerId), again = ctx.chat ? AGAIN : "";
  if (other && other.offerId !== instead) return { gone: `Only one service can stay on offer while the computer sleeps, and ${quoted(other.name)} does.${again}` };
  // Less than it said is still within the yes: where the limits are enough by now they stay as they are.
  const missing = ctx.chat && await missingLimits(ctx, own, depositFor(terms.price));
  return missing && !sameLimits(limits, missing) ? { gone: `What the bot may do alone has changed since this question.${again}` } : null;
}

/** Names a decision with everything it is for. `stays`: the service is on offer during a sleep after it. */
export function decided(terms: ServiceTerms, figures: string | undefined, stays: boolean, { instead, limits }: Along): string {
  const own = stays ? asleepDecision(terms, figures) : figures!;
  return instead || limits ? fingerprint("along", terms, [own, instead ?? "", JSON.stringify(limits ?? null)]) : own;
}
/** The question with everything it is for. */
function whole(quote: Quote, own: Own, data: OfferData, stays: boolean): Quote {
  const { terms, instead, limits } = data, said = stays ? whileAsleep(quote, terms, own.services.find(row => row.offerId === instead)) : quote;
  return { ...said, fingerprint: decided(terms, quote.fingerprint, stays, data), lines: [...said.lines, ...(limits ? [
    { label: "Without asking", value: ordersWords(limits) }, { label: "Network", value: `at most ${words(sol(limits.networkLamports))} for all of these together` }] : [])] };
}

/** For `wantedSince`: the person wants this service on offer only with a bot. Nobody is asked about that, so no request tells of it. */
const onlyAwake = (offerId: string) => `only_awake:${offerId}:`;
export const noteOnlyAwake = (ctx: BotContext, offerId: string): void => void ctx.events.add(`${onlyAwake(offerId)}${ctx.events.last("run", 1)[0]?.seq ?? 0}`, { type: "run", what: "only_awake" });
/** What the person wanted after this yes. In the chat the rest of a yes that was cut off comes later, and the newer wish wins over it. */
function wantedSince(ctx: BotContext, ask: Ask, offerId: string) {
  const asks = ctx.events.last("ask", 200), yes = (ctx.chat && asks.find(event => event.ask === ask.id && event.state === "approved")?.seq) ?? Infinity;
  const limits = ctx.events.last("limits", 20).find(event => event.state !== "ended");
  return {
    /** Everything was turned off, or limits were set: by a yes of their own, or by this one before it was cut off. */
    limits: limits && limits.seq > yes ? limits.state : null,
    onlyAwake: ctx.events.last("run", 200).some(event => event.seq > yes && event.key.startsWith(onlyAwake(offerId))),
    /** The place during a sleep went to another service. */
    another: asks.some(event => event.seq > yes && event.ask !== ask.id && event.state === "approved" && (event.kind === "offer" || event.kind === "offer_change") && !!(ctx.asks.get(event.ask)?.data as Along | undefined)?.asleep),
  };
}
/**
 * What a yes brings after the terms, which are the only step that costs something. All of this is free and the same when it is
 * done twice, so after a stop anywhere `settle` goes on with it where AgenC keeps the passphrase itself. Until then the service is
 * off offer and says why, and the other one keeps its place during a sleep to the last.
 */
async function bring(ctx: BotContext, ask: Ask<OfferData>, run: OwnerRun, service: Service): Promise<AskEnd> {
  const { asleep, instead, limits } = ask.data, { offerId } = service, keep = (offerId: string, on: boolean) => ofOwner(run, "earn.keepOnOffer", { agentId: ctx.agentId, offerId, on });
  const half: AskEnd = { state: "failed", outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again.", ref: offerId };
  const off: AskEnd = { state: "done", outcome: "The service is there, but everything was turned off meanwhile, so it is not on offer.", ref: offerId };
  const since = () => wantedSince(ctx, ask, offerId), newer = since();
  if (newer.limits === "off") return off;
  // Somebody took it off offer again, or gave the place to another one. That one keeps it then.
  if (asleep && !service.asleep && !newer.onlyAwake && (service.state === "paused" || newer.another)) return half;
  try {
    const own = await readOwn(ctx);
    if (limits && !newer.limits && await missingLimits(ctx, own, service.deposit)) {
      if (!await saveLimits(ctx, run, limits, () => since().limits === "off")) return off;
      // Whoever was asked for limits before has answered that with this.
      const waits = ctx.asks.find("limits", "limits");
      if (waits?.state === "open") ctx.asks.close(waits.id, { state: "replaced", outcome: "Other limits hold since then." });
    }
    if (asleep && !service.asleep && !newer.onlyAwake) {
      if (instead && sleeper(own, offerId)?.offerId === instead) await keep(instead, false);
      await keep(offerId, true);
    }
  } catch (error) {
    // Refused, so trying again would not help. Any other error leaves the request open to be looked up.
    if (!nothingSent(error)) throw error;
    return half;
  }
  if (asleep && !ctx.chat) await tellRoutines(ctx, service, ask.id);
  return { state: "done", ...await nowIs(ctx, offerId, asleep), ref: offerId };
}

/** The chat hears once which routines wake the bot for its orders. */
export async function tellRoutines(ctx: BotContext, service: Service, key: string): Promise<void> {
  ctx.notices.add({ id: `service:${service.id}:routines:${key}`, kind: "attention", text: routineWords(service, await routinesFor(ctx, service)) });
}

/** An answer was lost. The terms are looked up and never sent again. The rest goes on in the chat. On the screen it counts only when the wallet service has it. */
async function goesOn(ctx: BotContext, ask: Ask<OfferData>, rest: AskEnd | null, mine: (row: Service) => boolean): Promise<AskEnd | null> {
  if (rest?.state === "failed" || (rest === null && !isOnlySleep(ask.quoteId))) return rest;
  const service = (await readOwn(ctx)).services.find(row => mine(row) && row.state !== "retired");
  // Cut off once more: the next look goes on with it.
  if (ctx.chat && service) return bring(ctx, ask, ctx.chat.run, service).catch((error: unknown) => { ctx.log(`the rest of a yes: ${(error as Error)?.message}`); return null; });
  if (!ask.data.asleep) return rest;
  if (service?.asleep) {
    await tellRoutines(ctx, service, ask.id);
    return { state: "done", ...ASLEEP_WHEN, ref: service.offerId };
  }
  return rest ? { state: "failed", outcome: "The terms are in place, but the service does not stay on offer while the computer sleeps. Your bot can ask you again." } : without(ctx, ask);
}

async function current(ctx: BotContext, offerId: string): Promise<Service | { gone: string }> {
  const service = (await readOwn(ctx)).services.find(row => row.offerId === offerId);
  if (!service) return { gone: "That service does not exist any more." };
  return service.state === "retired" ? { gone: "That service was taken off for good." } : service;
}

/**
 * How long an answer that was lost is looked for. The wallet service writes what it did before it answers, and a quote
 * ends after five minutes. Without a trace after this nothing was sent.
 */
const SETTLE_MS = 7 * 60_000;
const lost = new Map<string, number>();
function without(ctx: BotContext, ask: Ask): AskEnd | null {
  const since = lost.get(ask.id) ?? ctx.now();
  lost.set(ask.id, since);
  if (ctx.now() - since < SETTLE_MS) return null;
  lost.delete(ask.id);
  return { state: "failed", outcome: "It did not go through. Nothing was sent." };
}

/** What the wallet service wrote about a quote it was given a yes for. */
async function ofQuote(ctx: BotContext, ask: Ask, done: Pick<AskEnd, "outcome" | "next">): Promise<AskEnd | null> {
  const row = ask.quoteId ? await ctx.reader.call("earn.operation", { agentId: ctx.agentId, quoteId: ask.quoteId }) : null;
  if (row?.state === "confirmed") return { state: "done", ...done, ref: row.offerId };
  if (row?.state === "failed") return { state: "failed", outcome: "It did not go through. Nothing was paid." };
  return row ? null : without(ctx, ask);
}

/**
 * What a yes brought, as the wallet service has it: a service that stayed on offer during a sleep still does after a new price.
 * The chat hears what the bot does next. `asleep`: the question named the routine.
 */
async function nowIs(ctx: BotContext, offerId: string, asleep?: boolean): Promise<Pick<AskEnd, "outcome" | "next">> {
  const service = await current(ctx, offerId), stays = "asleep" in service && service.asleep;
  if (!ctx.chat) return stays ? ASLEEP_WHEN : LIVE_WHEN;
  if (!stays) return { outcome: KEEP_WAITING };
  return { outcome: !asleep ? ASLEEP_WHEN.outcome
    : `${ASLEEP_WHEN.outcome} ${routineAgreed(ctx, every(service.terms.hours))} Then call market_sell with action list, which waits until it is on offer, and tell the person.` };
}

const no = async (): Promise<AskEnd> => ({ state: "declined", outcome: "Nothing was sent." });

const offer: AskHandler<OfferData> = {
  kind: "offer",
  async quote(ctx, ask) {
    const own = await readOwn(ctx), { terms, asleep } = ask.data;
    if (own.services.some(row => row.name === terms.name && row.state !== "retired"))
      return { gone: "The bot already has a service with that name." };
    return await outdated(ctx, own, ask.data) ?? whole(serviceQuote("offer", await askFigures(ctx, terms, ask.id), terms, null), own, ask.data, asleep === true);
  },
  async approve(ctx, ask, quote, run) {
    const { terms } = ask.data;
    await run("earn.offer", { agentId: ctx.agentId, offer: offerOf(terms, ask.id), fundingQuoteId: quote.quoteId });
    const made = (await readOwn(ctx)).services.find(row => row.name === terms.name && row.state !== "retired");
    return made ? bring(ctx, ask, run, made) : { state: "done", ...LIVE_WHEN };
  },
  decline: no,
  settle: async (ctx, ask) => goesOn(ctx, ask, await ofQuote(ctx, ask, LIVE_WHEN), row => row.name === ask.data.terms.name),
};

const change: AskHandler<ChangeData> = {
  kind: "offer_change",
  async quote(ctx, ask) {
    const { terms, asleep, limits } = ask.data;
    const service = await current(ctx, ask.data.offerId);
    if ("gone" in service) return service;
    const back = service.state === "paused";
    const same = !back && sameTerms(service.terms, terms);
    if (same && (!asleep || service.asleep) && !limits) return { gone: "The service already is like that." };
    const own = await readOwn(ctx), over = await outdated(ctx, own, ask.data, service.offerId);
    if (over) return over;
    const quote = same ? sleepQuote(ctx, ask, service) : serviceQuote(back ? "back" : "change", await askFigures(ctx, terms, ask.id, service.offerId), terms, service.terms);
    const after = stays(service, terms, asleep), said = whole(quote, own, ask.data, after);
    return after || !service.asleep ? said : { ...said, lines: [...said.lines, { label: "While asleep", value: `Not on offer any more while the computer sleeps. That needs at least ${LEAST_HOURS} hours to deliver.` }] };
  },
  async approve(ctx, ask, quote, run) {
    const { offerId, terms } = ask.data;
    if (!isOnlySleep(quote.quoteId)) await run("earn.offer", { agentId: ctx.agentId, offerId, offer: offerOf(terms, ask.id), fundingQuoteId: quote.quoteId });
    const service = await current(ctx, offerId);
    return "gone" in service ? { state: "done", ...LIVE_WHEN, ref: offerId } : bring(ctx, ask, run, service);
  },
  decline: no,
  settle: async (ctx, ask) => goesOn(ctx, ask, isOnlySleep(ask.quoteId) ? null : await ofQuote(ctx, ask, await nowIs(ctx, ask.data.offerId)), row => row.offerId === ask.data.offerId),
};

const GONE_FOR_GOOD = "It is off the marketplace for good.";
const retire: AskHandler<RetireData> = {
  kind: "retire_service",
  async quote(ctx, ask): Promise<Quote | { gone: string }> {
    const service = await current(ctx, ask.data.offerId);
    if ("gone" in service) return service;
    const figures = fingerprint("retire", service.terms);
    // Off offer first, then off for good.
    const cost = sol(2n * MOST_FEE);
    return {
      quoteId: `retire-${ask.id}-${figures}`, expiresAt: ctx.now() + 30 * 60_000,
      heading: `Take the service ${quoted(service.name)} off for good`,
      lines: [
        { label: "Buyers pay", value: `${words(service.price)} for each order` },
        { label: "After it", value: "Nobody can order it again, and it cannot come back. The same name later is a new service." },
        { label: "Orders", value: "An order that waits or is being done has to be finished first." },
        { label: "Paid now", value: `up to ${words(cost)} for the network` },
        { label: "Comes back", value: "Nothing. The cost of putting it on offer is not returned." },
      ],
      text: publicText(service.terms), ...BY_BOT, total: `up to ${words(cost)}`, costs: [cost], paidBy: "bot", fingerprint: figures,
    };
  },
  async approve(ctx, ask, _quote, run) {
    const { offerId } = ask.data;
    await ofOwner(run, "earn.retireOffer", { agentId: ctx.agentId, offerId });
    return { state: "done", outcome: GONE_FOR_GOOD, ref: offerId };
  },
  decline: no,
  async settle(ctx, ask) {
    const { offerId } = ask.data as RetireData;
    const service = (await readOwn(ctx)).services.find(row => row.offerId === offerId);
    return service?.state === "retired" ? { state: "done", outcome: GONE_FOR_GOOD, ref: offerId } : without(ctx, ask);
  },
};

export const asks = [offer, change, retire] as unknown as AskHandler<never>[];

/**
 * Asks the owner. A proposal for the same service that still waits is replaced when it says something else: the owner
 * must never see an older one than the bot just named.
 */
export function askOwner<D extends object>(ctx: BotContext, input: { kind: "offer" | "offer_change" | "retire_service"; subject: string;
  title: string; reason: string; by: string; data: D; fingerprint: string }): Ask<D> {
  const waiting = ctx.asks.find(input.kind, input.subject);
  if (waiting?.state === "open" && JSON.stringify(waiting.data) !== JSON.stringify(input.data))
    ctx.asks.close(waiting.id, { state: "gone", outcome: "The bot asked again with other terms." });
  if (waiting && ["approved", "unknown"].includes(waiting.state))
    throw new BotFailure("busy", "The last answer about this service is still being carried out. Ask for the status.", "later");
  return ctx.asks.open(input);
}
