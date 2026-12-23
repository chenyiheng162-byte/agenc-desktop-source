/** The three decisions about a service that only the owner takes: offer it, change it or put it back, take it off for good. */
import type { EarnFundingQuote } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Ask, type AskEnd, type AskHandler, type BotContext, type OwnerRun, type Quote } from "../contract.js";
import { sol, words } from "../money.js";
import { quoted } from "../words.js";
import { BY_BOT, MOST_FEE, serviceQuote } from "./figures.js";
import { ASLEEP_WHEN, isOnlySleep, LEAST_HOURS, routinesFor, routineWords, sleepQuote, stays, whileAsleep } from "./asleep.js";
import { ofOwner, readOwn, type Own, type Service } from "./services.js";
import { fingerprint, offerOf, publicText, sameTerms, type ServiceTerms } from "./terms.js";

/** `asleep`: and it stays on offer while the computer sleeps (asleep.ts). */
export interface OfferData { terms: ServiceTerms; asleep?: true }
export interface ChangeData { offerId: string; terms: ServiceTerms; before: ServiceTerms; back: boolean; asleep?: true }
export interface RetireData { offerId: string; name: string }

/** The owner is the one who can wake the bot: without a word in the chat nobody waits, and the service stays off offer. */
export const LIVE_WHEN = { outcome: "The service is on offer only while your bot waits for orders.", next: "Write to your bot now: Wait for orders." };

/** The wallet service's figures for these terms. It checks every rule of the marketplace on the way and sends nothing. */
export function askFigures(ctx: BotContext, terms: ServiceTerms, setupId: string, offerId?: string): Promise<EarnFundingQuote> {
  return ctx.reader.call("earn.quote", { agentId: ctx.agentId, offer: offerOf(terms, setupId), ...(offerId && { offerId }) });
}

/** One service at a time stays on offer during a sleep. */
export const sleeper = (own: Own, offerId?: string) => own.services.find(row => row.asleep && row.offerId !== offerId);
const taken = (other: Service) => ({ gone: `Only one service can stay on offer while the computer sleeps, and ${quoted(other.name)} does.` });

const keep = (ctx: BotContext, run: OwnerRun, offerId: string) => ofOwner(run, "earn.keepOnOffer", { agentId: ctx.agentId, offerId, on: true });

/** The chat hears once which routines wake the bot for its orders. */
export async function tellRoutines(ctx: BotContext, service: Service, key: string): Promise<void> {
  ctx.notices.add({ id: `service:${service.id}:routines:${key}`, kind: "attention", text: routineWords(service, await routinesFor(ctx, service)) });
}

/** An answer was lost, and the sleep was part of the yes: it counts only when the wallet service has it. */
async function withSleep(ctx: BotContext, ask: Ask, rest: AskEnd | null, mine: (row: Service) => boolean): Promise<AskEnd | null> {
  if (rest?.state === "failed" || (rest === null && !isOnlySleep(ask.quoteId))) return rest;
  const service = (await readOwn(ctx)).services.find(row => mine(row) && row.state !== "retired");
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

/** What a yes brought, as the wallet service has it: a service that stayed on offer during a sleep still does after a new price. */
async function nowIs(ctx: BotContext, offerId: string): Promise<Pick<AskEnd, "outcome" | "next">> {
  const service = await current(ctx, offerId);
  return "asleep" in service && service.asleep ? ASLEEP_WHEN : LIVE_WHEN;
}

const no = async (): Promise<AskEnd> => ({ state: "declined", outcome: "Nothing was sent." });

const offer: AskHandler<OfferData> = {
  kind: "offer",
  async quote(ctx, ask) {
    const own = await readOwn(ctx);
    if (own.services.some(row => row.name === ask.data.terms.name && row.state !== "retired"))
      return { gone: "The bot already has a service with that name." };
    const { terms, asleep } = ask.data, other = asleep && sleeper(own);
    if (other) return taken(other);
    const quote = serviceQuote("offer", await askFigures(ctx, terms, ask.id), terms, null);
    return asleep ? whileAsleep(quote, terms) : quote;
  },
  async approve(ctx, ask, quote, run) {
    const { terms, asleep } = ask.data;
    await run("earn.offer", { agentId: ctx.agentId, offer: offerOf(terms, ask.id), fundingQuoteId: quote.quoteId });
    const made = (await readOwn(ctx)).services.find(row => row.name === terms.name && row.state !== "retired");
    if (asleep && made) {
      await keep(ctx, run, made.offerId);
      await tellRoutines(ctx, made, ask.id);
    }
    return { state: "done", ...(asleep ? ASLEEP_WHEN : LIVE_WHEN), ...(made && { ref: made.offerId }) };
  },
  decline: no,
  async settle(ctx, ask) {
    const { terms, asleep } = ask.data, rest = await ofQuote(ctx, ask, LIVE_WHEN);
    return asleep ? withSleep(ctx, ask, rest, row => row.name === terms.name) : rest;
  },
};

const change: AskHandler<ChangeData> = {
  kind: "offer_change",
  async quote(ctx, ask) {
    const { terms, asleep } = ask.data;
    const service = await current(ctx, ask.data.offerId);
    if ("gone" in service) return service;
    const back = service.state === "paused";
    const same = !back && sameTerms(service.terms, terms);
    if (same && (!asleep || service.asleep)) return { gone: "The service already is like that." };
    const other = asleep && sleeper(await readOwn(ctx), service.offerId);
    if (other) return taken(other);
    const quote = same ? sleepQuote(ctx, ask, service) : serviceQuote(back ? "back" : "change", await askFigures(ctx, terms, ask.id, service.offerId), terms, service.terms);
    if (stays(service, terms, asleep)) return whileAsleep(quote, terms);
    return !service.asleep ? quote : { ...quote, lines: [...quote.lines, { label: "While asleep", value: `Not on offer any more while the computer sleeps. That needs at least ${LEAST_HOURS} hours to deliver.` }] };
  },
  async approve(ctx, ask, quote, run) {
    const { offerId, terms, asleep } = ask.data;
    if (!isOnlySleep(quote.quoteId)) await run("earn.offer", { agentId: ctx.agentId, offerId, offer: offerOf(terms, ask.id), fundingQuoteId: quote.quoteId });
    if (asleep) {
      await keep(ctx, run, offerId);
      const service = await current(ctx, offerId);
      if (!("gone" in service)) await tellRoutines(ctx, service, ask.id);
    }
    return { state: "done", ...await nowIs(ctx, offerId), ref: offerId };
  },
  decline: no,
  async settle(ctx, ask) {
    const { offerId, terms, asleep } = ask.data;
    const rest = isOnlySleep(ask.quoteId) ? null : await ofQuote(ctx, ask, await nowIs(ctx, offerId));
    return asleep ? withSleep(ctx, ask, rest, row => row.offerId === offerId) : rest;
  },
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
