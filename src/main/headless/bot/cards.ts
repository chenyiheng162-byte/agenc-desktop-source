/**
 * A question on a card in the chat, for clients that show one (`elicitation` in MCP). AgenC writes the card and the person
 * taps on it. So this is the one yes that no model can write, and where a person has given one, money needs it.
 *
 * Nobody is locked out by a card that they do not see:
 * - One that the client puts away, that fails, or that is answered faster than anybody reads was seen by nobody. From then on
 *   this connection asks in words.
 * - A no can come from the client itself, so it says no more than that nobody said yes. After two in a row this connection asks
 *   in words too.
 * - A person who writes yes after a minute in which nobody touched the card, and once more after another minute, sees none.
 *   Then words count again in this client, until the next yes on a card.
 *
 * What that gives away: a model that was talked into something can write the yes itself once the person has said no to two
 * cards in a row, or has touched none for two minutes. It cannot shorten that.
 */
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { Card, ToolCall } from "./contract.js";
import { readWhole, writeWhole } from "./store/lines.js";

export interface CardTimes {
  /** What comes sooner was no person. */
  soonMs: number;
  /** So long after its start a call may still wait for a tap. */
  waitMs: number;
  /** So long a card stays in the chat. */
  staysMs: number;
  /** So long nobody has touched a card before a yes in words says that perhaps none is in sight. */
  aloneMs: number;
}
const TIMES: CardTimes = { soonMs: 1_500, waitMs: 45_000, staysMs: 30 * 60_000, aloneMs: 60_000 };
const DAY_MS = 86_400_000;
/** What a call that waited hears. nobody: a no, from a person or from the client. stands: the card is still there, and nobody waits for it any more. */
type Heard = "yes" | "nobody" | "stands" | "unseen";
/** The conversation a card belongs to: as the background part knows it, and as the client named it with the call. */
export interface Where { session: string; meta?: Record<string, unknown> | undefined }
interface Standing { end(): void; heard: ((heard: Heard) => void) | null }
/** `clients`: where a person has said yes on a card. `alone`: since when nobody has touched the cards of a question that needs a tap, and how often a yes in words came instead. */
interface Known { clients: string[]; alone: Record<string, { since: number; wrote: number }> }

export class Cards {
  readonly times: CardTimes;
  /** No card any more on this connection. */
  #off = false;
  #tapped = false;
  #asked = false;
  #noes = 0;
  /** Until the first card that nobody answered in time. After that no call is held up any more. */
  #waits = true;
  readonly #standing = new Map<string, Standing>();
  /** When a call that had waited for a tap was over, so that its question came into the chat. */
  readonly #told = new Map<string, number>();

  /** `on`: whether this connector uses cards at all. `file`: see `Known`. `late`: a yes that no call waits for any more. */
  constructor(private readonly on: boolean, private readonly server: Server, private readonly file: string, private readonly late: (card: Card, where: Where) => void,
    private readonly log: (line: string) => void = () => {}, times: Partial<CardTimes> = {}) {
    this.times = { ...TIMES, ...times };
  }

  get #client(): string { return (this.server.getClientVersion()?.name ?? "").slice(0, 100); }
  #known(): Known {
    let known: Partial<Known> | null = null;
    try { known = readWhole<Known>(this.file); } catch { /* it is learned again */ }
    return { clients: known?.clients ?? [], alone: known?.alone ?? {} };
  }
  #keep({ clients, alone }: Known): void {
    const now = Date.now(), open = Object.entries(alone).filter(([, { since }]) => now - since < DAY_MS);
    try { writeWhole(this.file, JSON.stringify({ v: 1, clients, ...(open.length > 0 && { alone: Object.fromEntries(open) }) }) + "\n"); } catch { /* it is known here until this connection ends */ }
  }
  /** Only a yes shows that a person sees cards in this client. */
  #note(yes: boolean): void {
    this.#tapped = yes;
    const { clients, alone } = this.#known(), client = this.#client, others = clients.filter(name => name !== client);
    if (clients.includes(client) !== yes || Object.keys(alone).length > 0) this.#keep({ clients: yes ? [...others, client].slice(-20) : others, alone: {} });
  }
  #learn(heard: Heard, ask: string): void {
    if (heard === "stands") return;
    this.#noes = heard === "nobody" ? this.#noes + 1 : 0;
    if (heard === "yes") this.#off = false;
    else if (heard === "unseen" || this.#noes >= 2) this.#off = true;
    if (heard !== "nobody") return this.#note(heard === "yes");
    const { clients, alone: { [ask]: touched, ...alone } } = this.#known();
    if (touched) this.#keep({ clients, alone });
  }

  /** What the background part hears of this client with every call. */
  get shows(): ToolCall["cards"] {
    if (!this.on || this.#off || !this.server.getClientCapabilities()?.elicitation?.form) return undefined;
    return this.#tapped || this.#known().clients.includes(this.#client) ? "tapped" : "shown";
  }
  get standing(): string[] { return [...this.#standing.keys()]; }
  /** These questions are over, so nobody has to answer them. */
  end(asks: readonly string[] = []): void { for (const ask of asks) this.#standing.get(ask)?.end(); }
  /** So long ago this question came into the chat, when its call had waited for a tap first. The background part only knows when the call began. */
  told(ask: unknown): number | undefined {
    const at = this.#told.get(String(ask));
    return at === undefined ? undefined : performance.now() - at;
  }

  /**
   * They wrote yes where only a tap is one. "again": nobody has touched the card for a minute, so perhaps none is in sight.
   * "words": so it is once more after that, and from now on this client counts as one in which nobody has tapped.
   */
  wrote(ask: string): "again" | "words" | undefined {
    const known = this.#known(), alone = known.alone[ask];
    if (!alone || Date.now() - alone.since < this.times.aloneMs) return undefined;
    if (alone.wrote > 0) { this.#note(false); return "words"; }
    this.#keep({ ...known, alone: { ...known.alone, [ask]: { since: Date.now(), wrote: 1 } } });
    return "again";
  }

  /** Shows the card, in the place of an earlier one for the same question, and waits for the tap until then. */
  async ask(card: Card, where: Where, until: number, signal?: AbortSignal): Promise<Heard> {
    if (!this.shows) return "unseen";
    this.#standing.get(card.ask)?.end();
    const standing = this.#show(card, where);
    // A client that shows none says so at once. Then the question goes on in words.
    const waits = this.#waits ? until - performance.now() : 0, ms = Math.max(waits, this.times.soonMs);
    return new Promise(resolve => {
      const heard = (what: Heard) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        standing.heard = null;
        // Nobody gets the answer of a call that was given up.
        if (!signal?.aborted) this.#told.set(card.ask, performance.now());
        resolve(what);
      };
      const leave = () => heard("stands");
      const timer = setTimeout(() => { if (waits === ms) this.#waits = false; leave(); }, ms);
      signal?.addEventListener("abort", leave, { once: true });
      standing.heard = heard;
    });
  }

  #show(card: Card, where: Where): Standing {
    // The first thing a server asks has the number 0, and clients made with the SDK take back nothing with that number.
    if (!this.#asked) void this.server.ping().catch(() => {});
    this.#asked = true;
    const known = this.#known();
    if (card.only && !known.alone[card.ask]) this.#keep({ ...known, alone: { ...known.alone, [card.ask]: { since: Date.now(), wrote: 0 } } });
    const away = new AbortController(), since = performance.now();
    const over = () => { if (this.#standing.get(card.ask) === standing) this.#standing.delete(card.ask); };
    const standing: Standing = { heard: null, end: () => { over(); away.abort("This question is over."); } };
    this.#standing.set(card.ask, standing);
    // A form without fields: the client has nothing to show but the words and the two answers.
    void this.server.elicitInput({ message: card.text, requestedSchema: { type: "object", properties: {} }, ...(where.meta && { _meta: where.meta }) }, { signal: away.signal, timeout: this.times.staysMs })
      .then(({ action }): [Heard, string] => [action === "cancel" || performance.now() - since < this.times.soonMs ? "unseen" : action === "accept" ? "yes" : "nobody", action],
        (error: { code?: number; message?: string }): [Heard, string] => [error?.code === ErrorCode.RequestTimeout || error?.code === ErrorCode.ConnectionClosed ? "stands" : "unseen", `${error?.code} ${error?.message}`])
      .then(([what, how]) => {
        this.log(`card ${card.ask}: ${how} after ${Math.round(performance.now() - since)} ms`);
        over();
        this.#learn(what, card.ask);
        if (standing.heard) standing.heard(what);
        else if (what === "yes") this.late(card, where);
      });
    return standing;
  }
}
