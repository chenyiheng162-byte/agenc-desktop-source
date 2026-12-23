/**
 * What the guarded wallet service of agenc-protocol does, played in front of one that has no guard yet: the same
 * names, shapes and refusals (`GuardMethods` in contract.ts). It is no protection, only a part to test modules with.
 * A capability the service itself names is left to the service.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { outputAgreementFromSpec, requiredDeliveryFiles } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { JobView, Money, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import type { OpenWallet, WalletLink } from "../background/wallet.js";
import { GUARD_CAPABILITIES, MAX_LIMITS_MS, WORK_KINDS, type BotLimits, type Finality, type GuardMethods, type LimitsEnd, type LimitsInput,
  type LimitsView, type WorkKind } from "../contract.js";

/** Owner methods that spend nothing and widen nothing. Everything else needs `owner.run`. */
export const FREE_METHODS: ReadonlySet<string> = new Set([
  "overview", "polls.set", "shared.set", "work.list", "work.quote", "work.pending", "work.inspect", "work.quoteManual",
  "approvals.page", "approvals.get", "approvals.outcome", "approvals.refresh", "approvals.list", "approvals.wait",
  "jobs.list", "jobs.get", "jobs.wait", "jobs.delivery", "jobs.file", "jobs.reviewRecord", "jobs.inbox", "jobs.dismiss",
  "jobs.draftReview", "jobs.callOutcome", "jobs.ratingQuote", "jobs.turnDownQuote", "jobs.contestPage", "jobs.contestReceipts",
  "jobs.contestQuote", "jobs.contestRegistrations", "jobs.readDeliveryChunk", "jobs.refund", "activity.list", "earn.quote",
  "earn.operation", "wallet.transferQuote", "wallet.pendingTransfers", "wallet.operationOutcome", "wallet.moneyHistory",
  "wallet.usdcCredits", "wallet.creditQuote", "wallet.quoteHire", "wallet.quotePost", "market.find", "business.status",
  "listings.inquiries", "backup.check",
]);
const READS_BEFORE_ENROLLING = new Set(["overview", "polls.set", "activity.list", "market.find"]);
/** Still free after the limits ended: what finishes the work in hand. */
const NO_YES = new Set(["work.decide", "approvals.decide", "jobs.decideContest", "child.decide"]);

interface Use { kind: "claim" | "order"; ref: string; cents: number; at: number; state: "out" | "back" | "lost" | "spent" | "freed" }
interface Saved {
  salt: string; secret: string | null; tries: number; waitUntil: number | null;
  limits: BotLimits | null; uses: Use[]; network: string; agentId: string | null;
}

const refuse = (code: ConstructorParameters<typeof WalletClientError>[0], message: string, retryable?: boolean): never => {
  throw new WalletClientError(code, message, retryable);
};
/** Dollars in cents, rounded up. Null when the service gave no price. */
function cents(money: Money): number | null {
  if (money.mint) return Math.ceil(Number(BigInt(money.units ?? money.lamports)) / 10_000);
  return money.usdCents === null ? null : Math.ceil(money.usdCents);
}

export function kindsOf(job: Pick<WorkerJobView, "criteria" | "contest" | "offlineBlocker" | "request">): WorkKind[] {
  const kinds: WorkKind[] = [];
  if (job.contest) kinds.push("contest");
  if (/pull request/i.test(job.offlineBlocker ?? "")) kinds.push("pull_request");
  let files: boolean;
  try { files = requiredDeliveryFiles(outputAgreementFromSpec({ acceptance: job.criteria })) !== undefined; } catch { files = true; }
  kinds.push(files ? "files" : "text");
  return kinds;
}

export interface StandInOptions {
  now?(): number;
  /** Answers for `chain.finality`. Without it everything asked about is final. */
  finality?(signatures: string[]): Promise<({ signature: string } & Finality)[]>;
}

export function withStandIn(open: OpenWallet, file: string, options: StandInOptions = {}): OpenWallet {
  return async start => {
    const link = await open(start);
    const { capabilities } = await link.owner.call("overview", { localOnly: true });
    const real = new Set(capabilities);
    if (GUARD_CAPABILITIES.every(name => real.has(name))) return link;
    const book = new Book(link, file, options, real);
    return { ...link, down: link.down, close: link.close, owner: book.owner(link.owner), agent: async id => book.agent(await link.agent(id), id) };
  };
}

class Book {
  #saved: Saved;
  readonly #file: string;
  readonly #link: WalletLink;
  readonly #options: StandInOptions;
  readonly #real: ReadonlySet<string>;

  constructor(link: WalletLink, file: string, options: StandInOptions, real: ReadonlySet<string>) {
    this.#link = link;
    this.#file = file;
    this.#options = options;
    this.#real = real;
    this.#saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Saved
      : { salt: randomBytes(16).toString("hex"), secret: null, tries: 0, waitUntil: null, limits: null, uses: [], network: "0", agentId: null };
  }

  #now() { return this.#options.now?.() ?? Date.now(); }
  #keep() {
    writeFileSync(this.#file + ".part", JSON.stringify(this.#saved), { mode: 0o600 });
    renameSync(this.#file + ".part", this.#file);
  }
  /** The service underneath, past this book. */
  #raw<T>(method: string, params: unknown): Promise<T> {
    return (this.#link.owner.call as (method: string, params: unknown) => Promise<T>)(method, params);
  }
  #digest(secret: string) { return createHash("sha256").update(this.#saved.salt).update(secret).digest("hex"); }

  #check(secret: unknown): void {
    const { waitUntil } = this.#saved;
    if (this.#saved.secret === null) refuse("NOT_ALLOWED", "This wallet has no passphrase yet.");
    if (waitUntil !== null && this.#now() < waitUntil)
      throw new WalletClientError("BUSY", `Too many wrong tries. Try again in ${Math.ceil((waitUntil - this.#now()) / 1000)} seconds.`, true, waitUntil);
    if (typeof secret === "string" && this.#digest(secret) === this.#saved.secret) {
      if (this.#saved.tries || waitUntil !== null) { this.#saved.tries = 0; this.#saved.waitUntil = null; this.#keep(); }
      return;
    }
    this.#saved.tries += 1;
    if (this.#saved.tries >= 5) this.#saved.waitUntil = this.#now() + Math.min(30_000 * 2 ** (this.#saved.tries - 5), 15 * 60_000);
    this.#keep();
    refuse("NOT_ALLOWED", "That passphrase is not right. Nothing was sent.");
  }

  // -------------------------------------------------------------- limits

  #view(): LimitsView {
    const { limits, uses, network } = this.#saved;
    if (!limits) return { limits: null, state: "off", endedBy: null, left: null };
    const claims = uses.filter(use => use.kind === "claim");
    const orders = uses.filter(use => use.kind === "order" && use.state !== "freed");
    const sum = (rows: Use[]) => rows.reduce((total, use) => total + use.cents, 0);
    const left = {
      ms: Math.max(0, limits.until - this.#now()),
      networkLamports: String(BigInt(limits.networkLamports) > BigInt(network) ? BigInt(limits.networkLamports) - BigInt(network) : 0n),
      jobs: Math.max(0, (limits.work?.jobs ?? 0) - claims.length),
      riskCents: Math.max(0, (limits.work?.totalCents ?? 0) - sum(claims.filter(use => use.state === "out" || use.state === "lost"))),
      orders: Math.max(0, (limits.buy?.orders ?? 0) - orders.length),
      spendCents: Math.max(0, (limits.buy?.totalCents ?? 0) - sum(orders)),
    };
    const workEnd: LimitsEnd | null = !limits.work ? null : left.jobs === 0 ? "jobs" : left.riskCents === 0 && !claims.some(use => use.state === "out") ? "risk" : null;
    const buyEnd: LimitsEnd | null = !limits.buy ? null : left.orders === 0 ? "orders" : left.spendCents === 0 ? "spend" : null;
    const endedBy = left.ms === 0 ? "time" : left.networkLamports === "0" ? "network"
      : (!limits.work || workEnd) && (!limits.buy || buyEnd) ? workEnd ?? buyEnd : null;
    return { limits, state: endedBy ? "ended" : "on", endedBy, left };
  }

  #set(input: { agentId: string; limits: LimitsInput }): LimitsView {
    const { limits } = input;
    const whole = (value: unknown, min: number) => Number.isSafeInteger(value) && (value as number) >= min;
    const { work, buy } = limits;
    if (!whole(limits.until, 1) || limits.until <= this.#now() || limits.until > this.#now() + MAX_LIMITS_MS || !/^(0|[1-9]\d{0,18})$/.test(limits.networkLamports) ||
        (!work && !buy) ||
        (work && (!work.kinds.length || work.kinds.some(kind => !WORK_KINDS.includes(kind)) || !whole(work.jobs, 1) || !whole(work.perJobCents, 1) ||
          !whole(work.totalCents, work.perJobCents) || !whole(work.minPayCents, 0))) ||
        (buy && (!whole(buy.orders, 1) || !whole(buy.perOrderCents, 1) || !whole(buy.totalCents, buy.perOrderCents) || typeof buy.payAlone !== "boolean")))
      refuse("BAD_REQUEST", "These limits are not complete.");
    this.#saved.limits = { ...structuredClone(limits), id: "lim_" + randomUUID().slice(0, 8), setAt: this.#now() };
    this.#saved.agentId = input.agentId;
    // A deposit that is out stays at risk under the new limits as well.
    this.#saved.uses = this.#saved.uses.filter(use => use.kind === "claim" && use.state === "out").map(use => ({ ...use, at: this.#now() }));
    this.#saved.network = "0";
    this.#keep();
    return this.#view();
  }

  /** What the limits leave for an order right now, as the one spending setting the service has today. */
  async #policy(agentId: string): Promise<void> {
    const { limits, state, left } = this.#view();
    const buy = state === "on" && limits?.buy && left && left.orders > 0 ? limits.buy : null;
    const each = buy ? Math.min(buy.perOrderCents, left!.spendCents) : 0;
    // Its day counts what was spent before as well, so the day gets the whole sum, never less.
    await this.#raw("agents.setPolicy", { agentId, policy: { askAboveCents: each,
      refill: { enabled: each > 0, topUpToCents: 0, perDayCents: each > 0 ? buy!.totalCents + 100 : 0 } } });
  }

  async #settleOrders(agentId: string): Promise<void> {
    const open = this.#saved.uses.filter(use => use.kind === "order" && use.state === "out");
    if (!open.length) return;
    const { jobs } = await this.#raw<{ jobs: JobView[] }>("jobs.list", { agentId, role: "buying", limit: 50 });
    let changed = false;
    for (const use of open) {
      const status = jobs.find(job => job.id === use.ref)?.status;
      const state = status === "paid" ? "spent" : status && ["refunded", "failed", "declined"].includes(status) ? "freed" : null;
      if (state) { use.state = state; changed = true; }
    }
    if (changed) this.#keep();
  }

  async #apply(agentId: string, id: string): Promise<{ approved: boolean }> {
    const quote = (await this.#raw<WorkerQuote[]>("work.pending", { scopedWork: true })).find(row => row.id === id && row.agentId === agentId);
    if (!quote) return refuse("NOT_ALLOWED", "This quote expired. Request a new one.");
    const { job, action, charge } = quote;
    const deposit = cents(job.deposit);
    const network = BigInt(charge.lamports) - (action === "claim" && !job.deposit.mint ? BigInt(job.deposit.lamports) : 0n);
    if (action === "claim") {
      const { limits, state, left } = this.#view();
      const work = limits?.work;
      const pay = cents(job.payout);
      const no = (why: string) => refuse("APPROVAL_REQUIRED", why);
      if (!work || !left || state !== "on") return no("The limits do not allow a new job now.");
      if (left.jobs < 1) return no("The number of jobs in the limits is used up.");
      if (kindsOf(job).some(kind => !work.kinds.includes(kind))) return no("The limits do not allow this kind of job.");
      if (deposit === null || deposit > work.perJobCents) return no("The deposit of this job is above the limit for one job.");
      if (deposit > left.riskCents) return no("The deposit of this job is above what the limits leave at risk.");
      if (pay === null || pay < work.minPayCents) return no("This job pays less than the limits ask for.");
      if (network > BigInt(left.networkLamports)) return no("The network cost is above what the limits leave.");
      // Written before anything is signed. A stop in between leaves it counted, never forgotten.
      this.#saved.uses = this.#saved.uses.filter(use => use.kind !== "claim" || use.ref !== job.task);
      this.#saved.uses.push({ kind: "claim", ref: job.task, cents: deposit, at: this.#now(), state: "out" });
      this.#keep();
    }
    const spent = this.#saved.network;
    this.#saved.network = String(BigInt(spent) + (network > 0n ? network : 0n));
    this.#keep();
    try {
      const done = await this.#raw<{ approved: boolean }>("work.decide", { id, approve: true });
      const use = this.#saved.uses.find(row => row.kind === "claim" && row.ref === job.task);
      if (use && action !== "claim") { use.state = action === "submit" || job.depositReturns === true ? "back" : "lost"; this.#keep(); }
      return done;
    } catch (error) {
      // The service says so itself when nothing was sent. Anything else stays counted.
      if (error instanceof WalletClientError && /nothing was (sent|spent)/i.test(error.message)) {
        this.#saved.network = spent;
        if (action === "claim") this.#saved.uses = this.#saved.uses.filter(use => use.kind !== "claim" || use.ref !== job.task);
        this.#keep();
      }
      throw error;
    }
  }

  // --------------------------------------------------------- connections

  owner(client: WalletClient): WalletClient {
    return { ...client, role: client.role, agentId: client.agentId, close: () => client.close(),
      call: ((method: string, params: Record<string, unknown> = {}, options?: { signal?: AbortSignal }) => this.#ownerCall(client, method, params, options)) as WalletClient["call"] };
  }

  async #ownerCall(client: WalletClient, method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown> {
    const pass = () => (client.call as (m: string, p: unknown, o?: unknown) => Promise<unknown>)(method, params, options);
    const guarded = this.#real.has("owner-guard-v1");
    if (method.startsWith("owner.") && guarded) return pass();
    if (method.startsWith("limits.") && this.#real.has("standing-limits-v1")) return pass();
    if (method === "chain.finality") return this.#real.has("finality-v1") ? pass() : await this.#finality(params.signatures as string[]);
    if (method === "overview") {
      const overview = await pass() as { capabilities: string[] };
      return { ...overview, capabilities: [...new Set([...overview.capabilities, ...GUARD_CAPABILITIES])] };
    }
    if (guarded) return pass();
    if (method === "owner.state") return { enrolled: this.#saved.secret !== null, waitUntil: this.#saved.waitUntil !== null && this.#saved.waitUntil > this.#now() ? this.#saved.waitUntil : null };
    if (method === "owner.enroll") {
      if (this.#saved.secret !== null) refuse("NOT_ALLOWED", "This wallet has a passphrase already.");
      if (typeof params.secret !== "string" || Buffer.from(params.secret, "base64").length !== 32) refuse("BAD_REQUEST", "The passphrase secret is not valid.");
      this.#saved.secret = this.#digest(params.secret as string);
      this.#keep();
      return { enrolled: true };
    }
    if (method === "owner.check") { this.#check(params.secret); return { ok: true }; }
    if (method === "owner.change") {
      this.#check(params.secret);
      if (typeof params.next !== "string" || Buffer.from(params.next, "base64").length !== 32) refuse("BAD_REQUEST", "The passphrase secret is not valid.");
      this.#saved.secret = this.#digest(params.next as string);
      this.#keep();
      return { ok: true };
    }
    if (method === "limits.get") return this.#view();
    if (method === "limits.off") { this.#saved.limits = null; this.#keep(); if (this.#saved.agentId) await this.#policy(this.#saved.agentId); return this.#view(); }
    if (method === "limits.set") return refuse("NOT_ALLOWED", "Only the owner can do this, with the passphrase.");
    if (method === "owner.run") {
      this.#check(params.secret);
      const inner = (params.params ?? {}) as Record<string, unknown>;
      if (params.method === "limits.set") {
        const view = this.#set(inner as unknown as { agentId: string; limits: LimitsInput });
        await this.#policy(String(inner.agentId));
        return view;
      }
      if (typeof params.method !== "string" || /^(owner|limits)\./.test(params.method)) refuse("BAD_REQUEST", "That is not an owner method.");
      return this.#raw(params.method as string, inner);
    }
    if (this.#saved.secret === null && !READS_BEFORE_ENROLLING.has(method)) return refuse("NOT_ALLOWED", "Set the passphrase first.");
    if (FREE_METHODS.has(method) || (NO_YES.has(method) && params.approve === false) || (method === "earn.set" && params.enabled === false)) return pass();
    return refuse("NOT_ALLOWED", "Only the owner can do this, with the passphrase.");
  }

  async #finality(signatures: string[]): Promise<GuardMethods["chain.finality"]["result"]> {
    if (!this.#options.finality) return { rows: signatures.map(signature => ({ signature, state: "finalized" as const, slot: 1, at: null })) };
    return { rows: await this.#options.finality(signatures) };
  }

  agent(client: WalletClient, agentId: string): WalletClient {
    return { ...client, role: client.role, agentId: client.agentId, close: () => client.close(),
      call: ((method: string, params: Record<string, unknown> = {}, options?: { signal?: AbortSignal }) => this.#agentCall(client, agentId, method, params, options)) as WalletClient["call"] };
  }

  async #agentCall(client: WalletClient, agentId: string, method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown> {
    const pass = () => (client.call as (m: string, p: unknown, o?: unknown) => Promise<unknown>)(method, params, options);
    if (method === "chain.finality") return this.#real.has("finality-v1") ? pass() : await this.#finality(params.signatures as string[]);
    if (this.#real.has("standing-limits-v1")) return pass();
    if (method === "limits.mine") return this.#view();
    if (method === "work.apply") return this.#apply(agentId, String(params.id));
    if (method === "jobs.approve") {
      const { limits } = this.#view();
      if (!limits?.buy?.payAlone) refuse("APPROVAL_REQUIRED", "The owner accepts deliveries.");
      return pass();
    }
    if (method === "market.hire" || method === "market.post") {
      await this.#settleOrders(agentId);
      await this.#policy(agentId);
      const result = await pass() as { job: JobView; approval: unknown };
      if (result.approval === null && !["needs_approval", "declined", "failed"].includes(result.job.status) &&
          !this.#saved.uses.some(use => use.kind === "order" && use.ref === result.job.id)) {
        this.#saved.uses.push({ kind: "order", ref: result.job.id, cents: cents(result.job.price) ?? 0, at: this.#now(), state: "out" });
        this.#keep();
        await this.#policy(agentId);
      }
      return result;
    }
    return pass();
  }
}
