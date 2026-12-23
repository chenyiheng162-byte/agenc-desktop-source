/** For tests only: the background part as the owner's pages see it, in memory. It keeps what was asked of it. */
import { BotFailure, type Ask, type BotClient, type BotConfig, type BotStatus, type ChannelMethod, type ChannelMethods, type LimitsInput, type LimitsView, type Quote } from "../../contract.js";
import { answerOf } from "../../registry.js";
import { ownerSecret, saltOf } from "../secret.js";

export const PASS = "four plain old words";
const OWNER = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
export const CONFIG: BotConfig = {
  v: 1, version: "0.0.0", network: "mainnet", createdAt: 1, ownerSalt: saltOf(OWNER), agentId: "agent_1",
  bot: "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN", owner: OWNER,
};

export const quoteOf = (id: string, more: Partial<Quote> = {}): Quote => ({
  quoteId: `q-${id}`, expiresAt: Date.now() + 299_000, heading: `Pay for order ${id}`,
  lines: [{ label: "To", value: "seller cGfHiC...QPizuN" }, { label: "Price", value: "1.00 USDC" }, { label: "Network", value: "0.0021 SOL" }],
  total: "1.00 USDC and 0.0021 SOL", costs: [{ asset: "USDC", units: "1000000" }, { asset: "SOL", units: "2100000" }], paidBy: "bot",
  warning: "A payment is final.", fingerprint: `f-${id}`, ...more,
});
export const askOf = (id: string, more: Partial<Ask> = {}): Ask => ({
  id, kind: "pay", subject: id, title: `Order ${id}`, reason: "", by: "chat", openedAt: 1, until: Date.now() + 3_600_000, state: "open",
  quoteId: null, fingerprint: null, outcome: null, data: null, ...more,
});

/** A background part inside the test, as a screen in another process sees it: every refusal comes with its words, and no answer in time is one as well. */
export const channelOf = (ask: <M extends ChannelMethod>(method: M, params: ChannelMethods[M]["params"]) => Promise<ChannelMethods[M]["result"]>): BotClient => ({
  close: () => undefined,
  call: (method, params, options) => new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new BotFailure("unknown_outcome", "AgenC did not answer in time.", "later")), options?.timeoutMs ?? 30_000);
    ask(method, params).then(resolve, (error: unknown) => {
      const answer = answerOf(error);
      reject(answer.ok ? error : new BotFailure(answer.error, answer.message, answer.again, answer.data));
    }).finally(() => clearTimeout(late));
  }),
});

/** What a no to a payment answers. */
export const BY_ITSELF = "Nothing is paid now. Without another decision 1.00 USDC is paid by itself on Dec 23, 14:00 UTC.";

export class Desk {
  asks: Ask[] = [];
  /** What a yes answers, by ask. */
  outcomes: Record<string, string> = {};
  /** How a yes ends, by ask, when it does not go through. */
  ends: Record<string, Ask["state"]> = {};
  nexts: Record<string, string> = {};
  /** What `asks.quote` answers, by ask. A list is used up one by one, the last one stays. */
  quotes: Record<string, Quote[]> = {};
  /** Every yes and no that arrived, and every quote that was asked for. */
  readonly log: string[] = [];
  readonly secrets = new Set<string>();
  waitUntil: number | null = null;
  limits: LimitsView = { limits: null, state: "off", endedBy: null, left: null };
  /** Runs before an answer goes out. Throwing here is a lost or refused answer. */
  before: (method: string, params: Record<string, unknown>) => void | Promise<void> = () => undefined;
  other: (method: string, params: Record<string, unknown>) => unknown = (method) => { throw new Error(method); };
  /** The request that another way out opens, as the part that owns the first one makes it. */
  instead: (ask: Ask, choice: string, words: string) => Ask = () => { throw new BotFailure("gone", "That is not possible any more."); };
  /** What the bar above the pages is made of. */
  status: () => BotStatus = () => ({
    version: "0", setup: true, ready: true, offline: false, network: "mainnet", limits: this.limits, jobs: [], orders: [], services: [], asks: [], paid: [], deposits: [], backup: null, screen: true,
    purse: { known: true, sol: "0.1 SOL", usdc: "3.00 USDC", heldSol: "0 SOL", heldUsdc: "0.00 USDC" },
  });
  #secret: Promise<string> | null = null;

  secret(): Promise<string> {
    this.#secret ??= ownerSecret(Buffer.from(PASS), CONFIG.ownerSalt).then((bytes) => bytes.toString("base64"));
    return this.#secret;
  }

  async check(secret: unknown): Promise<void> {
    this.secrets.add(String(secret));
    if (secret !== await this.secret()) throw new BotFailure("bad_input", "No.", "now", { passphrase: true });
  }

  readonly client = async (): Promise<BotClient> => ({
    close: () => undefined,
    call: async (method, given) => {
      const params = given as Record<string, unknown>;
      const find = () => this.asks.find((ask) => ask.id === params.id)!;
      /** The next quote, noted with its ask as the background part does it. */
      const quote = (ask: Ask): Quote => {
        const list = this.quotes[ask.id]!;
        const next = list.length > 1 ? list.shift()! : list[0]!;
        Object.assign(ask, { quoteId: next.quoteId, fingerprint: next.fingerprint, instead: next.instead });
        return next;
      };
      const answer = async (): Promise<unknown> => {
        switch (method) {
          case "owner.state": return { enrolled: true, salt: CONFIG.ownerSalt, waitUntil: this.waitUntil, config: CONFIG };
          case "asks.list": return { asks: structuredClone(this.asks) };
          case "asks.quote": {
            this.log.push(`quote ${params.id}`);
            const ask = find();
            if (ask.state !== "open") return { ask, quote: null, changed: false };
            const before = ask.fingerprint;
            const next = quote(ask);
            return { ask: { ...ask }, quote: next, changed: before !== null && before !== next.fingerprint };
          }
          case "asks.approve": {
            await this.check(params.secret);
            const ask = find();
            if (ask.state !== "open") return { ask: { ...ask }, quote: null, changed: false };
            if (ask.quoteId !== params.quoteId) return { quote: quote(ask), ask: { ...ask }, changed: true };
            this.log.push(`yes ${params.id} ${params.quoteId}`);
            Object.assign(ask, { state: this.ends[ask.id] ?? "done", outcome: this.outcomes[ask.id] ?? `Order ${ask.id} is paid.`, next: this.nexts[ask.id] });
            for (const other of this.asks) if (other.subject === ask.subject && other.state === "declined") delete other.instead;
            return { ask: { ...ask }, quote: null, changed: false };
          }
          case "asks.decline":
            if (find().state !== "open") return { ask: { ...find() } };
            this.log.push(`no ${params.id}`);
            Object.assign(find(), { state: "declined", outcome: this.quotes[params.id as string]?.[0]?.instead ? BY_ITSELF : "Nothing was sent." });
            return { ask: { ...find() } };
          case "limits.get": return this.limits;
          case "limits.off":
            this.log.push("off");
            this.limits = { limits: null, state: "off", endedBy: null, left: null };
            return this.limits;
          case "limits.set": {
            await this.check(params.secret);
            const next = params.limits as LimitsInput;
            this.log.push(`limits ${JSON.stringify(next)}`);
            this.limits = { limits: { ...next, id: "lim-1", setAt: 1 }, state: "on", endedBy: null, left: { ms: next.until - Date.now(), networkLamports: next.networkLamports,
              jobs: next.work?.jobs ?? 0, riskCents: next.work?.totalCents ?? 0, orders: next.buy?.orders ?? 0, spendCents: next.buy?.totalCents ?? 0 } };
            return this.limits;
          }
          case "asks.instead": {
            this.log.push(`instead ${params.id} ${params.choice} ${params.words}`);
            const next = this.instead(find(), params.choice as string, params.words as string);
            this.asks.push(next);
            return next;
          }
          case "status": return this.status();
          default: return this.other(method, params);
        }
      };
      await this.before(method, params);
      return answer() as never;
    },
  });
}
