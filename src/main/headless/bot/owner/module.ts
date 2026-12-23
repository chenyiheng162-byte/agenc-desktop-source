/**
 * Two kinds of requests that belong to the owner's own money and word: more
 * money for the bot's wallet, and other limits. A bot can only have another
 * part ask. The tools are for a wallet that is looked after in the chat
 * (chat.ts).
 *
 * `top_up`: data is an Amount, subject its currency ("USDC" or "SOL").
 * `limits`: data is a LimitsInput, subject "limits".
 */
import { createHash } from "node:crypto";
import type { WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import type { PaymentOutcome, TransferQuote, TransferRequest } from "../../../../vendor/agenc-wallet/money-operations.js";
import { nothingSent } from "../background/asks.js";
import type { Amount, Ask, AskEnd, AskHandler, BotContext, BotModule, LimitsInput, LimitsView, Quote } from "../contract.js";
import { BotFailure } from "../contract.js";
import { amountOf, sum, sumWords, words } from "../money.js";
import { when } from "../words.js";
import { answer, chatAsks, wallet } from "./chat.js";
import { gather } from "./gather.js";
import { limitsLines, limitsProblem, mostAtRisk } from "./limits.js";

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const no = async (): Promise<AskEnd> => ({ state: "declined", outcome: "Nothing was sent." });

const request = (ctx: BotContext, { asset, units }: Amount): TransferRequest => asset === "USDC"
  ? { kind: "fund", agentId: ctx.agentId, asset, amount: { units } }
  : { kind: "fund", agentId: ctx.agentId, asset, amount: { lamports: units } };

/** What leaves the owner's wallet at most. */
const costsOf = (quote: TransferQuote): Amount[] =>
  sum(quote.asset === "USDC" ? [amountOf(quote.credit), amountOf(quote.fee), amountOf(quote.rent)] : [amountOf(quote.maximumDebit)]);

/** Refused on the chain, which costs its fee, or never taken by it. The wallet service names the fee only when one was spent. */
export const refusedWords = ({ actualFee }: PaymentOutcome): string => actualFee === undefined ? "The network did not take it. The money is where it was."
  : `The network refused it. The money is where it was, only the network cost of ${words(amountOf(actualFee))} was spent.`;

/** What became of a payment, by the wallet service's own record. */
function endOf(outcome: PaymentOutcome | null, amount: Amount): AskEnd {
  if (outcome === null) return { state: "failed", outcome: "Nothing was sent." };
  if (outcome.state === "confirmed") return { state: "done", outcome: `${words(amount)} went to the bot's wallet.`, ref: outcome.signature };
  if (outcome.state === "failed") return { state: "failed", outcome: refusedWords(outcome), ref: outcome.signature };
  return { state: "unknown", outcome: "It is on its way. AgenC looks after it and does not send it again.", ref: outcome.signature };
}

const topUp: AskHandler<Amount> = {
  kind: "top_up",
  async quote(ctx, ask): Promise<Quote> {
    const quote = await ctx.reader.call("wallet.transferQuote", request(ctx, ask.data));
    const costs = costsOf(quote);
    const rent = quote.asset === "USDC" && BigInt(quote.rent.lamports) > 0n ? amountOf(quote.rent) : null;
    return {
      quoteId: quote.id, expiresAt: quote.expiresAt, heading: `Send ${words(ask.data)} to your bot`,
      lines: [
        { label: "From", value: "your wallet" },
        { label: "To", value: "the bot's wallet" },
        { label: "Amount", value: words(amountOf(quote.credit)) },
        { label: "Network", value: words(amountOf(quote.fee)) + (rent ? `, and ${words(rent)} to open its USDC account` : "") },
        { label: "Then left", value: words(amountOf(quote.retained)) },
      ],
      total: sumWords(costs), costs, paidBy: "owner",
      warning: "What the bot's wallet holds is the most your bot can ever lose.",
      fingerprint: digest([ask.data, quote.payer, quote.recipient, quote.asset ?? "SOL"]),
    };
  },
  async approve(ctx, ask, quote, run): Promise<AskEnd> {
    const key = `step:top_up:${quote.quoteId}`;
    ctx.events.add(key, { type: "step", op: quote.quoteId, what: `top up ${words(ask.data)}`, state: "begun" });
    // Exactly this quote, once. The wallet service writes it down before it sends it.
    const end = endOf(await run("wallet.confirmTransfer", { id: quote.quoteId }).catch((error: unknown) => {
      // Refused before anything was signed, so this step is over. An update of AgenC waits for its end.
      if (nothingSent(error)) ctx.events.add(`${key}:end`, { type: "step", op: quote.quoteId, what: "top up", state: "failed" });
      throw error;
    }), ask.data);
    if (end.state !== "unknown") ctx.events.add(`${key}:end`, { type: "step", op: quote.quoteId, what: "top up", state: end.state === "done" ? "done" : "failed", ...(end.ref && { ref: end.ref }) });
    return end;
  },
  decline: no,
  async settle(ctx, ask): Promise<AskEnd | null> {
    if (ask.quoteId === null) return { state: "failed", outcome: "Nothing was sent." };
    const end = endOf(await ctx.reader.call("wallet.operationOutcome", { id: ask.quoteId }), ask.data);
    if (end.state === "unknown") return null;
    ctx.events.add(`step:top_up:${ask.quoteId}:end`, { type: "step", op: ask.quoteId, what: "top up", state: end.state === "done" ? "done" : "failed", ...(end.ref && { ref: end.ref }) });
    return end;
  },
};

const newLimits: AskHandler<LimitsInput> = {
  kind: "limits",
  async quote(ctx, ask: Ask<LimitsInput>) {
    const problem = limitsProblem(ask.data, ctx.now());
    if (problem !== null) return { gone: problem };
    const fingerprint = digest(ask.data), { state } = await ctx.limits();
    return {
      quoteId: `limits-${fingerprint}`, expiresAt: Math.min(ask.until, ask.data.until), heading: "Let your bot do this alone",
      lines: limitsLines(ask.data, ctx.now()), total: `nothing now, later at most ${mostAtRisk(ask.data)}`, costs: [], paidBy: "nobody",
      ...(state === "on" && { warning: "These limits take the place of the ones you have now. All counts start again." }), fingerprint,
    };
  },
  async approve(ctx, ask, _quote, run): Promise<AskEnd> {
    const problem = limitsProblem(ask.data, ctx.now());
    if (problem !== null) throw new BotFailure("expired", problem);
    const view = await run("limits.set" as WalletMethod, { agentId: ctx.agentId, limits: ask.data } as never) as unknown as LimitsView;
    // Somebody turned everything off while this was on its way (chat.ts). Off is the last word.
    if (ctx.asks.get(ask.id)?.state === "replaced") {
      await ctx.reader.call("limits.off" as WalletMethod, { agentId: ctx.agentId } as never);
      return { state: "replaced", outcome: "Everything was turned off meanwhile." };
    }
    ctx.events.add(`limits:${view.limits?.id}:set`, { type: "limits", id: view.limits?.id ?? null, state: "set" });
    await ctx.limits().catch(() => undefined);
    return { state: "done", outcome: `The new limits hold until ${when(ask.data.until)}.` };
  },
  decline: async () => ({ state: "declined", outcome: "The limits stay as they are." }),
  async settle(ctx, ask): Promise<AskEnd> {
    // Setting limits sends nothing, so what holds now is the whole answer.
    const { limits } = await ctx.limits();
    const set = limits !== null && limits.until === ask.data.until && limits.networkLamports === ask.data.networkLamports;
    return set ? { state: "done", outcome: `The new limits hold until ${when(ask.data.until)}.` } : { state: "failed", outcome: "The limits stay as they were." };
  },
};

export const module: BotModule = { name: "owner", tools: [answer, wallet], asks: [...[topUp, newLimits, gather] as unknown as AskHandler<never>[], ...chatAsks] };
