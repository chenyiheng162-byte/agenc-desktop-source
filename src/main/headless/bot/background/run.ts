/**
 * The background part: one per account. It owns the wallet service, keeps what happened, and answers the connectors and
 * the owner's screen. It can read, say no and switch off. What spends or widens anything is checked by the wallet
 * service, against the limits or against the passphrase that comes with that one call.
 *
 * A wallet that is looked after in the chat has a passphrase that AgenC made and keeps (store/key.ts). The first tool of a
 * chat makes such a wallet, so nobody has to open this computer. Then the person's own answer opens it (chat.ts).
 */
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SeenService, WalletEvent, WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import {
  BotFailure, GUARD_CAPABILITIES, TOOL_MS, type BotConfig, type BotContext, type BotModule, type BotPaths, type BotStatus, type ChannelMethod, type ChatDesk,
  type ChannelMethods, type Finality, type GuardMethod, type GuardMethods, type LimitsView, type OwnerRun, type OwnerState, type Pace, type ToolAnswer, type ToolCall,
} from "../contract.js";
import { checkSolanaConnection, connectionFromInput } from "../../../market/marketConnection.js";
import type { Caller } from "../channel/server.js";
import { answerOf } from "../answers.js";
import { MODULES, runTool, toolsOf } from "../registry.js";
import { runGoesOn } from "../routine.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { Home } from "../owner/home.js";
import { waits as walletWaits } from "../owner/keeping.js";
import { BOT_SCOPE, makeWallet, type Making } from "../owner/making.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { prepareFolders } from "../paths.js";
import type { Feed } from "../package/release.js";
import { nodeCommand, serviceFile } from "../programs.js";
import { decidedInChat, holdsKey, KEY_INSIDE, keysHere, makeKey, makeOwnerKey, readKey, readOwnerKey } from "../store/key.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { noticeOf, openNotices } from "../store/notices.js";
import { askDesk } from "./asks.js";
import { openChat } from "./chat.js";
import { watchReleases } from "./newer.js";
import { openPresence } from "./presence.js";
import { watchReceipts } from "./receipts.js";
import { connectionInfo } from "./service.js";
import { collectStatus } from "./status.js";
import { inFiles, Strangers } from "../strangers.js";
import { COMMAND, decideInChat } from "../words.js";
import type { OpenWallet, WalletLink } from "./wallet.js";

export interface BackgroundDeps {
  paths: BotPaths;
  network: BotConfig["network"];
  version: string;
  /** The release page of this version. A private one has none. */
  feed?: Feed | null | undefined;
  open: OpenWallet;
  modules?: readonly BotModule[];
  now?(): number;
  log?(line: string): void;
  /** Tests only: asks a Solana connection which network it serves. */
  checkConnection?: typeof checkSolanaConnection;
  /** Tests only: `owner.enroll` makes a wallet without the owner's screen. */
  enroll?: boolean;
  /** The wallet service's program, for its `restore`. */
  program?: readonly string[];
  /** Tests only: how long quick and slow are. */
  quickMs?: number;
  lockedMs?: number;
  slowMs?: number;
}

export interface Background {
  handle(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown>;
  /** Null until setup is complete and the wallet service answers. */
  context(): BotContext | null;
  /** Resolves once the wallet service answered for the first time, whatever came of it. */
  readonly opened: Promise<void>;
  tick(): Promise<void>;
  woke(gapMs: number): Promise<void>;
  /** Every few seconds, for what has no hurry. */
  beat(): Promise<void>;
  /** An owner's screen came or went. */
  screens(count: number): void;
  /** True while somebody or something needs this process. */
  needed(): boolean;
  stop(): Promise<void>;
  /** Resolves when it stopped, whoever asked for it. */
  readonly ended: Promise<void>;
}

/** One method of the guard. Its types are ours until the client that Desktop carries has them. */
export function guard<M extends GuardMethod>(client: WalletClient, method: M, params: GuardMethods[M]["params"]): Promise<GuardMethods[M]["result"]> {
  return client.call(method as unknown as WalletMethod, params as never) as Promise<never>;
}

/** Short at first: a killed wallet service needs a moment to let go of its folder. */
const MAX_NOTICE_IDS = 20;
const RETRY_MS = [300, 700, 1_500, 3_000, 5_000, 15_000, 60_000];
/** In the middle of a payment it needs longer than one try. After this time it is another program that has the wallet. */
const LOCKED_MS = 45_000;
/** The answer of a call that replaced the wallet goes out first. */
const LEAVE_MS = 200;
/** How long a tool call waits for the wallet service to open. */
const FIRST_ANSWER_MS = 25_000;
const STARTING = () => new BotFailure("starting", "AgenC is starting. Try again in a few seconds.", "later");
/** The person's own tap on a card, as the connector brings it (cards.ts). */
function tapOf(value: unknown): ToolCall["tap"] {
  const { mark, ms } = (value ?? {}) as { mark?: unknown; ms?: unknown };
  return typeof mark === "string" && mark.length <= 8_192 ? { mark, ...(typeof ms === "number" && { ms }) } : undefined;
}
const text = (value: unknown, what: string, max = 8_192): string => {
  if (typeof value !== "string" || !value || value.length > max) throw new BotFailure("bad_input", `The ${what} is missing.`);
  return value;
};

/** The key that opens the bot's wallet. Made once. Without it an existing wallet cannot be opened by anybody. */
export function machineKey(paths: BotPaths): string {
  const saved = readKey(paths.machineKey);
  if (saved !== null) return saved;
  if (existsSync(paths.wallet) && readdirSync(paths.wallet, { recursive: true }).some(file => String(file).endsWith("vault.json")))
    throw new BotFailure("failed", "The key file of the bot's wallet is missing. Restore the backup.");
  return makeKey(paths.machineKey);
}

export function openBackground(deps: BackgroundDeps): Background {
  const { paths, network, version } = deps;
  const modules = deps.modules ?? MODULES;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const quickMs = deps.quickMs ?? 15_000, slowMs = deps.slowMs ?? 300_000;
  const tools = new Map(toolsOf(modules).map(tool => [tool.name, tool]));
  const events = openEvents(paths.events, now);
  const notices = openNotices(paths.notices, events.all(), now);
  const receipts = watchReceipts(events.all());
  const presence = openPresence(paths.waiting, now);
  const life = new AbortController();
  const listeners = new Set<(event: WalletEvent) => void>();
  const lanes = new Map<string, Promise<unknown>>();

  let config = readWhole<BotConfig>(paths.config);
  decideInChat(decidedInChat(paths), config?.bot);
  /** The owner's address, as the wallet service says it. */
  let owner = "";
  let link: WalletLink | null = null;
  let agent: WalletClient | null = null;
  let ctx: BotContext | null = null;
  let enrolled = false;
  let started = false;
  let screens = 0;
  let lastCall = 0;
  let limits: LimitsView | null = null;
  /** The wallet service stays closed while another wallet takes this one's place. */
  let away = false;
  /** The wallet service is open here, or about to be. */
  let holds = false;
  /** Another wallet is in the folder now. This process knows only the old one. */
  let replaced = false;
  const strangers = new Strangers(paths.strangers);
  const releases = watchReleases({ feed: deps.feed ?? null, file: join(paths.home, "state", "release.json"), version, notices, now, log, signal: life.signal });
  let firstOpen!: () => void;
  const opened = new Promise<void>(resolve => { firstOpen = resolve; });

  const alone = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (lanes.get(key) ?? Promise.resolve()).then(work, work);
    const settled = run.then(() => {}, () => {});
    lanes.set(key, settled);
    void settled.then(() => { if (lanes.get(key) === settled) lanes.delete(key); });
    return run;
  };

  const desk = askDesk(modules, openAsks(paths.asks, ask => {
    events.add(`ask:${ask.id}:${ask.state}:${events.last("ask", 1)[0]?.seq ?? 0}`, { type: "ask", ask: ask.id, kind: ask.kind, state: ask.state });
    const said = desk.said(ask);
    // An open call of this very question says it itself.
    if (said && !chat.tells(ask.id)) notices.add({ id: `ask:${ask.id}:${ask.state}`, kind: "answered", text: said });
  }, now), async secret => {
    const owner = link?.owner;
    if (!owner) throw STARTING();
    await checkSecret(secret);
    const run: OwnerRun = (method, params) => guard(owner, "owner.run", { secret, method, params }) as Promise<never>;
    return run;
  });
  const chat = openChat({ desk, secret: keptSecret, alone: work => alone("owner", work), now });

  let opens: { of: string; secret: string } | null = null;
  /** Opens a wallet that is looked after in the chat. It takes half a second once. */
  async function keptSecret(): Promise<string> {
    if (!owner) throw STARTING();
    if (opens?.of !== owner) {
      const passphrase = readOwnerKey(paths.ownerKey);
      if (passphrase === null) throw new BotFailure("off", "This wallet has a passphrase of its owner. It is decided about on the AgenC screen.");
      opens = { of: owner, secret: (await ownerSecret(Buffer.from(passphrase), saltOf(owner))).toString("base64") };
    }
    return opens.secret;
  }

  async function checkSecret(secret: string): Promise<void> {
    if (!link) throw STARTING();
    const { waitUntil } = await guard(link.owner, "owner.state", {});
    if (waitUntil && waitUntil > now()) throw new BotFailure("busy", "Too many wrong tries. Wait a moment, then type the passphrase again.", "later", { waitUntil });
    await guard(link.owner, "owner.check", { secret }).catch((error: { code?: string }) => {
      if (error?.code === "NOT_ALLOWED") throw new BotFailure("bad_input", "That passphrase is not right. Nothing was sent.", "now", { passphrase: true });
      throw error;
    });
  }

  /** A client that outlives the wallet service it talks to. */
  const steady = (role: "owner" | "agent"): WalletClient => ({
    role,
    get agentId() { return role === "agent" ? config?.agentId ?? null : null; },
    async call(method, params, options) {
      const client = role === "owner" ? link?.owner : agent;
      if (!client || life.signal.aborted) throw STARTING();
      return client.call(method, params, options);
    },
    close() { /* the connection belongs to the background part */ },
  });
  const reader = steady("owner"), wallet = steady("agent");

  async function readLimits(): Promise<LimitsView> {
    const view = await guard(wallet, "limits.mine", {});
    const key = `limits:${view.limits?.id}:ended`;
    if (view.state === "ended" && view.limits && !events.has(key)) {
      const { agents } = await reader.call("overview", { localOnly: true });
      const earn = agents.find(row => row.id === config?.agentId)?.earn;
      const { event, fresh } = events.add(key, { type: "limits", id: view.limits.id, state: "ended", ...(view.endedBy && { by: view.endedBy }),
        ...((earn?.heldChosenJob || earn?.state === "working") && { working: true }) });
      const notice = fresh && noticeOf(event);
      if (notice) notices.add(notice);
    }
    return limits = view;
  }

  const fail = (error: Error): never => { throw error; };
  const inTheChat: ChatDesk = {
    answer: (input, call) => chat.answer(ctx ?? fail(STARTING()), input, call),
    run: async (method, params) => guard(link?.owner ?? fail(STARTING()), "owner.run", { secret: await keptSecret(), method, params }) as Promise<never>,
  };

  // A balance or job list can be the first message after payment. Never block it on a slow receipt.
  let readingPay: Promise<void> | undefined;
  async function earnings(at: BotContext): Promise<void> {
    if (!readingPay) {
      const work = modules.find(module => module.awaitingPay?.(at));
      if (!work) return;
      readingPay = Promise.resolve().then(() => work.news?.(at))
        .then(() => { if (ctx === at && !at.signal.aborted) return lookForPayments(at); })
        .catch(() => { /* The regular receipt check will retry. */ })
        .finally(() => { readingPay = undefined; });
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([readingPay, new Promise<void>(resolve => { timer = setTimeout(resolve, 2_500); })]);
    } finally { clearTimeout(timer); }
  }

  const makeContext = (facts: BotConfig): BotContext => ({
    network, agentId: facts.agentId, bot: facts.bot, paths, now, signal: life.signal, wallet, reader,
    limits: readLimits,
    async finality(signature): Promise<Finality> {
      const [row] = (await guard(reader, "chain.finality", { signatures: [signature] })).rows;
      if (row?.signature !== signature) return { state: "unknown" };
      return row.state === "finalized" ? { state: row.state, slot: row.slot, at: row.at } : { state: row.state };
    },
    events, notices, asks: book, presence, alone, log,
    status: anew => status(anew),
    async news(scope) {
      const at = ctx;
      if (!at) return;
      if (scope === "earnings") return earnings(at);
      await Promise.all(modules.map(module => Promise.resolve(module.news?.(at)).catch(error => log(`${module.name} news: ${(error as Error)?.message}`))));
      await lookForPayments(at);
    },
    ...(decidedInChat(paths) && { chat: inTheChat }),
    replace,
    strange: wanted => strangers.has(wanted) || inFiles([paths.jobs, join(paths.home, "orders")], wanted),
    onWallet(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  });
  const book = desk.book;
  /** One look at a time, or a payment is noted by two. */
  const lookForPayments = (at: BotContext) => alone("receipts", () => receipts.look(at));

  function status(anew = false): Promise<BotStatus> {
    return collectStatus({ version, newer: releases.newer(), paths, network, setup: !!config, ready: !!ctx, ctx, modules, asks: book, events, anew, goes: chat.goes });
  }

  // ---- the wallet service: open, lost, opened again

  const pause = (ms: number) => new Promise<void>(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); life.signal.removeEventListener("abort", done); resolve(); }
    life.signal.addEventListener("abort", done, { once: true });
  });

  async function connected(): Promise<void> {
    const { capabilities, network: runs, main } = await link!.owner.call("overview", { localOnly: true });
    const missing = GUARD_CAPABILITIES.filter(name => !capabilities.includes(name));
    if (missing.length) throw new BotFailure("failed", `This wallet service does not fit this version of AgenC (${missing.join(", ")}).`);
    if (runs !== network) throw new BotFailure("failed", "The wallet service runs on another network.");
    enrolled = (await guard(link!.owner, "owner.state", {})).enrolled;
    owner = main.address;
    const facts = config;
    if (!facts) return;
    if (!enrolled || owner !== facts.owner) throw new BotFailure("failed", "The wallet in this folder is not the one AgenC was set up with. Restore the backup.");
    agent = await link!.agent(facts.agentId);
    writeWhole(paths.takeJobs, "{\"takeJobsFromOthers\":true}\n");
    ctx = makeContext(facts);
    const again = started;
    started = true;
    await desk.settle(ctx).catch(error => log(`looking up open requests: ${error?.message}`));
    for (const module of modules) await module.start?.(ctx).catch(error => log(`${module.name} start: ${error?.stack ?? error}`));
    if (again) await woken();
    schedule(0);
  }

  async function keep(): Promise<void> {
    let since = performance.now();
    for (let tries = 0; !life.signal.aborted; tries++) {
      while (away && !life.signal.aborted) await pause(100);
      if (life.signal.aborted) return;
      holds = true;
      let ending = false;
      try {
        const next = await deps.open({ paths, network, unlockSecret: machineKey(paths), log, onEvent: event => {
          for (const listener of listeners) listener(event);
          if (event.type !== "overview") hurry();
        } });
        if (life.signal.aborted) return void await next.close();
        link = next;
        await connected();
        // It may have been locked at first, by the wallet service of a background part that was just killed.
        problem = null;
        events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:up`, { type: "run", what: "wallet_up" });
        tries = -1;
        firstOpen();
        log(await next.down);
        since = performance.now();
      } catch (error) {
        log(`wallet service: ${(error as Error)?.message}`);
        const failed = error instanceof BotFailure && error.error === "failed" ? error : null;
        ending = !!failed && /already open in another program/.test(failed.message) && performance.now() - since < (deps.lockedMs ?? LOCKED_MS);
        problem = ending ? null : failed;
        firstOpen();
      }
      const old = link;
      link = agent = ctx = told = null;
      desk.forget();
      if (life.signal.aborted) return;
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:down`, { type: "run", what: "wallet_down" });
      await old?.close().catch(() => {});
      holds = false;
      await pause(RETRY_MS[Math.min(Math.max(tries, 0), ending ? 3 : RETRY_MS.length - 1)]!);
    }
  }
  /** Why the wallet service cannot be used at all, in words for the owner. */
  let problem: BotFailure | null = null;

  // ---- ticks: quick while a step is open or somebody is there, slow with work in hand, else none

  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | null = null;
  let soon = false;

  function pace(): Pace {
    if (!ctx) return "idle";
    if (screens > 0 || presence.waiting().length || now() - lastCall < 60_000 || receipts.open || book.list("unknown").length) return "quick";
    const wants = modules.map(module => module.pace?.(ctx!) ?? "idle");
    return wants.includes("quick") ? "quick" : wants.includes("slow") || book.list("open").length ? "slow" : "idle";
  }
  let told: Pace | null = null;
  /** When the next look is due, by the clock that timers use. */
  let due = Infinity;
  function unschedule(): void {
    clearTimeout(timer);
    due = Infinity;
  }
  function schedule(inMs?: number): void {
    if (life.signal.aborted || !ctx) return unschedule();
    const wants = pace();
    // The wallet service has a pace of its own. It reads as often as we do: fast, now and then, or only what is open there.
    if (told !== wants) {
      told = wants;
      const quick = wants === "quick";
      void reader.call("polls.set", { visible: quick, looking: quick, backgroundPolling: wants !== "idle" }).catch(() => { told = null; });
    }
    if (inMs === undefined && wants === "idle") return unschedule();
    const ms = inMs ?? (wants === "quick" ? quickMs : slowMs), at = performance.now() + ms;
    // A call never puts off a look that is due sooner. A chat that asks every few seconds would keep it from ever happening.
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { due = Infinity; void tick(); }, ms);
  }
  /** Something changed: look soon, however many things say so. */
  function hurry(): void {
    if (soon || !ctx) return;
    soon = true;
    setTimeout(() => { soon = false; void tick(); }, Math.min(1_000, quickMs)).unref();
  }

  function tick(): Promise<void> {
    return ticking ??= (async () => {
      const at = ctx;
      if (!at) return;
      book.expire();
      const part = async (name: string, work: () => Promise<unknown> | undefined) => {
        if (ctx !== at || life.signal.aborted) return;
        try { await work(); } catch (error) {
          const answer = answerOf(error);
          log(`${name}: ${answer.ok || answer.error === "failed" ? (error as Error)?.stack ?? error : answer.message}`);
        }
      };
      await part("limits", () => limits?.state === "off" ? undefined : readLimits());
      await part("receipts", () => lookForPayments(at));
      if (book.list("unknown").length) await part("requests", () => desk.settle(at));
      for (const module of modules) await part(module.name, () => module.tick?.(at));
    })().finally(() => { ticking = null; schedule(); });
  }

  async function woken(): Promise<void> {
    desk.forget();
    for (const module of modules) {
      // The wallet service can go while one of them is at it. And a computer that fell asleep in the middle of a start wakes modules that have not begun.
      if (!ctx) return;
      try { await module.wake?.(ctx); } catch (error) { log(`${module.name} wake: ${(error as Error)?.stack ?? error}`); }
    }
  }

  // ---- what connectors and the owner's screen ask

  function ownerState(waitUntil: number | null = null): OwnerState {
    return { enrolled, salt: saltOf(owner), waitUntil, config };
  }

  /** Every step of setup is looked up first, so a setup that was cut off goes on where it was. */
  async function enroll(secret: string): Promise<void> {
    if (!link) throw STARTING();
    if (!enrolled) await guard(link.owner, "owner.enroll", { secret });
    enrolled = true;
    await checkSecret(secret);
    const { agents } = await link.owner.call("overview", { localOnly: true });
    const made = agents.find(row => row.scope === BOT_SCOPE)
      ?? await guard(link.owner, "owner.run", { secret, method: "agents.create", params: { name: "Bot", scope: BOT_SCOPE } }) as (typeof agents)[number];
    const facts: BotConfig = { v: 1, version, network, createdAt: now(), ownerSalt: saltOf(owner), agentId: made.id, bot: made.address, owner };
    writeWhole(paths.config, JSON.stringify(facts) + "\n");
    config = facts;
    await connected();
  }

  /** The first tool of a chat needs a wallet and there is none: it is made here and now, with a passphrase that AgenC keeps. */
  async function setUp(): Promise<void> {
    if (config || !link) return;
    if (enrolled && readOwnerKey(paths.ownerKey) === null)
      throw new BotFailure("failed", `There is a wallet in this folder that nobody finished setting up. Nothing was changed. The person finishes it on the AgenC screen: ${COMMAND} owner --open`);
    // On the disk before anything is locked with it.
    if (readOwnerKey(paths.ownerKey) === null) makeOwnerKey(paths.ownerKey);
    await enroll(await keptSecret());
    log("a wallet was made for this chat");
  }

  function replace(source: Parameters<BotContext["replace"]>[0], whichBot?: Making["whichBot"]): ReturnType<BotContext["replace"]> {
    const service = serviceFile(), home = new Home(paths);
    const making: Making = { home, network, version, open: deps.open, program: deps.program ?? (service === null ? [] : nodeCommand(service)), now, log, say: log,
      whichBot: whichBot ?? (async () => { throw new BotFailure("bad_input", "This backup holds several wallets that could be the bot's."); }) };
    return alone("owner", async () => {
      if (replaced) throw STARTING();
      away = true;
      try {
        while (holds && !life.signal.aborted) { await link?.close().catch(() => {}); await pause(50); }
        const { aside } = await makeWallet(making, "kept", source);
        replaced = true;
        // Whoever asks from now on gets the other wallet, from a process that knows it.
        setTimeout(() => void stop(), 5_000).unref();
        return { config: home.config()!, aside };
      } finally { if (!replaced) away = false; }
    });
  }

  async function setLimits(input: ChannelMethods["limits.set"]["params"]): Promise<LimitsView> {
    if (!ctx || !link) throw STARTING();
    await checkSecret(text(input.secret, "passphrase"));
    const view = await guard(link.owner, "owner.run", { secret: input.secret, method: "limits.set",
      params: { agentId: ctx.agentId, limits: input.limits } }) as LimitsView;
    events.add(`limits:${view.limits?.id}:set`, { type: "limits", id: view.limits?.id ?? null, state: "set" });
    limits = view;
    schedule(0);
    return view;
  }

  async function setConnection(secret: string, wanted: string | null) {
    if (!link) throw STARTING();
    await checkSecret(secret);
    if (wanted === null) rmSync(paths.connection, { force: true });
    else {
      const read = connectionFromInput(wanted);
      if (!read.ok) throw new BotFailure("bad_input", read.message);
      const check = await (deps.checkConnection ?? checkSolanaConnection)(read.url);
      if (!check.ok) throw new BotFailure("bad_input", check.message);
      writeWhole(paths.connection, JSON.stringify({ url: read.url }) + "\n");
    }
    // The service reads it at its start. Its journals carry every open step over.
    void link.close();
    return connectionInfo(paths);
  }

  async function callTool(params: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer> {
    const tool = tools.get(text(params.name, "tool"));
    if (!tool) return { ok: false, error: "bad_input", message: "There is no such tool.", again: "never" };
    lastCall = now();
    const until = performance.now() + TOOL_MS, whole = AbortSignal.any([signal, AbortSignal.timeout(TOOL_MS)]);
    // The first message after a sleep starts everything. A chat waits for its answer, it does not come back for one.
    for (const end = performance.now() + FIRST_ANSWER_MS; !(config ? ctx : link && owner) && !problem && !whole.aborted && !life.signal.aborted && performance.now() < end;) await pause(100);
    if (!config && !problem) try { await alone("owner", setUp); } catch (error) { return answerOf(error); }
    const at = ctx, here = decidedInChat(paths);
    if (!at || replaced) return answerOf(problem ?? STARTING());
    decideInChat(here, at.bot);
    const words = JSON.stringify(params.args ?? {});
    // The code of a backup belongs into that tool alone, and nothing it is given goes out.
    if (tool.name !== "market_wallet" && holdsKey(words, keysHere(paths))) return { ok: false, error: "bad_input", message: `Nothing was sent. The text ${KEY_INSIDE}`, again: "never" };
    const session = text(params.session, "conversation", 100), call = text(params.call, "call", 200);
    // A bot that waits for work is here for as long as its call is open, not only in the moment it asked.
    const waits = tool.name === "market_work" && ["next", "wait"].includes(String((params.args as { action?: unknown } | undefined)?.action));
    if (waits) presence.wait(session);
    const gone = waits ? presence.here() : null;
    const seen = params.seen && typeof params.seen === "object" ? params.seen as SeenService : undefined;
    const cards = params.cards === "shown" || params.cards === "tapped" ? params.cards : undefined, tap = tool.name === "market_answer" ? tapOf(params.tap) : undefined;
    const asks: ToolCall = { session, call, signal: whole, seen, cards, tap, told: typeof params.told === "number" ? params.told : undefined, until };
    const run = () => runTool(tool, at, params.args, asks);
    let answer: ToolAnswer;
    try {
      answer = await run();
      if (here) answer = await chat.follow(at, answer, asks, until, run);
    } finally { gone?.(); }
    // Also a question: it brings the text of a delivery or of a job along.
    strangers.note(answer);
    // An answer to a question is what the person brings, so it alone keeps no run going.
    if (tool.name !== "market_answer") runGoesOn(at, session, answer.data);
    // Nobody waits for this tap any more. A question that it led to stands on a card of its own again.
    if (tap && tap.ms === undefined && answer.data?.state !== "asked") {
      const { what } = JSON.parse(tap.mark) as { what: string }, { answer: said } = params.args as { answer: string };
      // Two chats can show the same question, and what became of it is said once.
      sayLater(`tap:${answer.data?.state === "done" ? answer.data.ask : call}`, `On the card the person said ${said}: ${what.replace(/\?$/, "")}. ${answer.ok ? answer.text : answer.message}`);
    }
    if (Array.isArray(params.standing)) answer = { ...answer, over: params.standing.filter((id): id is string => typeof id === "string" && book.get(id)?.state !== "open" && !walletWaits(id)) };
    // This process knows only the wallet that was here before.
    if (replaced) { setTimeout(() => void stop(), LEAVE_MS); return answer; }
    schedule();
    // Nobody reads this answer, so it holds no notice.
    if (tap && tap.ms === undefined) return answer;
    // A status check may be the only call after a long sleep. Return up to one acknowledgement batch.
    const said = notices.pending(tool.name === "market_status" ? MAX_NOTICE_IDS : undefined);
    return said.length ? { ...answer, notices: said } : answer;
  }

  /** The next answer says it, also when another wallet is here by then. */
  function sayLater(id: string, words: string): void {
    if (replaced) prepareFolders(paths);
    const book = replaced ? openNotices(paths.notices, [], now) : notices;
    book.add({ id, kind: "answered", text: words });
    if (replaced) book.close();
  }

  /** The wallet service says in words what does not fit. The channel only passes a BotFailure on, so it becomes one here. */
  async function handle(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown> {
    try { return await handled(caller, method, params); } catch (error) {
      const said = error instanceof WalletClientError ? answerOf(error) : null;
      throw said && !said.ok ? new BotFailure(said.error, said.message, said.again, said.data) : error;
    }
  }
  async function handled(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown> {
    const p = params as never as { [M in ChannelMethod]: ChannelMethods[M]["params"] }[ChannelMethod] & Record<string, never>;
    const need = () => { if (!ctx) throw problem ?? STARTING(); return ctx; };
    const id = () => text(p.id, "request", 60);
    switch (method) {
      case "status": return status();
      case "tool.call": return releases.during(() => callTool(params, caller.signal));
      case "notice.shown": return void notices.shown(Array.isArray(params.ids) ? params.ids.filter(row => typeof row === "string").slice(0, MAX_NOTICE_IDS) : []);
      case "stop": return void setTimeout(() => void stop(), 50);
      case "owner.state": {
        if (problem) throw problem;
        if (!link) { await Promise.race([opened, pause(20_000)]); if (problem) throw problem; if (!link) throw STARTING(); }
        return ownerState((await guard(link.owner, "owner.state", {})).waitUntil);
      }
      case "owner.enroll": {
        if (!deps.enroll) throw new BotFailure("failed", `AgenC is set up on the AgenC screen only: ${COMMAND} owner --open`);
        if (config) throw new BotFailure("failed", "AgenC is already set up on this computer.");
        return alone("owner", async () => { await enroll(text(p.secret, "passphrase")); return ownerState(); });
      }
      case "owner.change": return alone("owner", async () => {
        need();
        await checkSecret(text(p.secret, "passphrase"));
        await guard(link!.owner, "owner.change", { secret: p.secret, next: text(p.next, "new passphrase") });
        return ownerState();
      });
      case "owner.run": need(); await checkSecret(text(p.secret, "passphrase"));
        return guard(link!.owner, "owner.run", { secret: p.secret, method: text(p.method, "step"), params: p.params });
      case "owner.read": need(); return reader.call(text(p.method, "question") as WalletMethod, (p.params ?? {}) as never);
      case "connection.get": return connectionInfo(paths);
      case "connection.set": return alone("owner", () => setConnection(text(p.secret, "passphrase"), p.url === null ? null : text(p.url, "address", 2_000)));
      case "asks.list": return { asks: book.list() };
      case "asks.quote": return desk.quote(need(), id());
      case "asks.approve": return alone("owner", async () => desk.approve(need(), id(), text(p.quoteId, "quote"), text(p.secret, "passphrase")));
      case "asks.decline": return { ask: await desk.decline(need(), id()) };
      case "asks.instead": return desk.instead(need(), id(), text(p.choice, "choice", 40), typeof p.words === "string" ? p.words : "");
      case "limits.get": need(); return readLimits();
      case "limits.set": return alone("owner", () => setLimits(params as unknown as ChannelMethods["limits.set"]["params"]));
      case "limits.off": {
        const at = need();
        limits = await guard(reader, "limits.off", { agentId: at.agentId });
        events.add(`limits:off:${events.last("limits", 1)[0]?.seq ?? 0}`, { type: "limits", id: null, state: "off" });
        return limits;
      }
      case "events.since": return { events: events.since(Number(p.seq) || 0, Number(p.limit) || 200) };
    }
  }

  let stopping: Promise<void> | null = null;
  function stop(): Promise<void> {
    return stopping ??= (async () => {
      life.abort();
      clearTimeout(timer);
      await ticking?.catch(() => {});
      await link?.close().catch(() => {});
      await kept;
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:stopped`, { type: "run", what: "stopped" });
      presence.close();
      events.close();
      notices.close();
      stopped();
    })();
  }
  let stopped!: () => void;
  const ended = new Promise<void>(resolve => { stopped = resolve; });

  events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:started`, { type: "run", what: "started" });
  const kept = keep();
  return {
    handle, opened, tick, stop, ended,
    context: () => ctx,
    async woke(gapMs) {
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:woke`, { type: "run", what: "woke", gapMs });
      log(`woke after ${Math.round(gapMs / 1000)} s`);
      if (link) await link.owner.call("overview", { fresh: true }).catch(() => {});
      await woken();
      schedule(0);
    },
    // A wallet that took the place of this one has notices of its own.
    beat: async () => { if (!replaced) await releases.beat(); },
    screens(count) { screens = count; schedule(count ? 0 : undefined); },
    needed: () => !!config || screens > 0,
  };
}
