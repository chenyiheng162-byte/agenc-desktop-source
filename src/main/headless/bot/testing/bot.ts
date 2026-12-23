/**
 * A bot in a test world, in two ways: its background part inside the test (fast, with your module and its context at
 * hand), or as the processes a Grok computer runs (to be killed, put to sleep and started again).
 *
 *   const home = await world.enrolledHome({ sol: 1, usdc: 5 });
 *   const bot = await startBot(world, home, [module]);
 *   const answer = await bot.tool("market_buy", { action: "post", ... });
 *   await bot.yes(answer.data.ask);          // the owner opens it, sees the quote and types the passphrase
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { BotContext, BotEvent, BotModule, ChannelMethod, ChannelMethods, LimitsInput, ToolAnswer } from "../contract.js";
import { openBackground, type Background } from "../background/run.js";
import { connectBot } from "../channel/client.js";
import { ADDRESS_LEFT_OUT } from "../registry.js";
import { program } from "./program.js";
import { eventually, registerForWork, type BotHome, type World } from "./world.js";

type Answer = ToolAnswer & { data: Record<string, any> };
type Shown = ChannelMethods["asks.approve"]["result"];

export interface RunningBot {
  readonly home: BotHome;
  readonly background: Background;
  readonly ctx: BotContext;
  tool(name: string, args?: Record<string, unknown>, session?: string): Promise<Answer>;
  /** Any method of the channel, as the owner's screen calls it. */
  ask<M extends ChannelMethod>(method: M, params?: ChannelMethods[M]["params"]): Promise<ChannelMethods[M]["result"]>;
  /** Opens the ask, looks at the quote, says yes to exactly it. */
  yes(ask: string): Promise<Shown>;
  no(ask: string): Promise<void>;
  /** As after setup: registered for work, with these limits. */
  mayWork(limits: LimitsInput): Promise<void>;
  /** Ends the background part and its wallet service cleanly. The home can be started again. */
  stop(): Promise<void>;
}

const running = new Set<RunningBot>();
/** What a home wrote down as begun, without a word about its end. */
const openSteps = (home: BotHome): string[] => {
  const last = new Map<string, string>();
  for (const line of existsSync(home.paths.events) ? readFileSync(home.paths.events, "utf8").split("\n").filter(Boolean) : []) {
    const event = JSON.parse(line) as BotEvent;
    if (event.type === "step") last.set(event.op, `${event.what}: ${event.state}`);
  }
  return [...last].filter(([, state]) => !/: (?:done|failed)$/.test(state)).map(([op, state]) => `${op} (${state})`);
};
/**
 * For `afterEach`, before `world.close()`. By then every step a journey began has ended, also after a kill or a lost
 * answer: an update and a removal wait for that. `open`: the journey leaves one open on purpose.
 */
export async function stopBots({ open = false } = {}): Promise<void> {
  const left = open ? [] : await Promise.all([...running].map(async bot =>
    await eventually(() => openSteps(bot.home).length === 0, "the end of every step", 10_000).then(() => [], () => openSteps(bot.home))));
  await Promise.all([...running].map(bot => bot.stop().catch(() => {})));
  if (left.flat().length) throw new Error("Steps that never ended: " + left.flat().join(", "));
}

/** One yes, as the owner's screen gives it. */
async function sayYes(ask: RunningBot["ask"], id: string, secret: string): Promise<Shown> {
  const { quote, ask: seen } = await ask("asks.quote", { id });
  if (!quote) throw new Error(`Nothing to say yes to: ${seen.state}, ${seen.outcome}`);
  return ask("asks.approve", { id, quoteId: quote.quoteId, secret });
}

export async function startBot(world: World, home: BotHome, modules: readonly BotModule[],
  { quickMs = 300, slowMs = 1_500, log = false } = {}): Promise<RunningBot> {
  const caller = { id: 0, role: "owner" as const, signal: new AbortController().signal };
  const faults: string[] = [];
  const background = openBackground({ paths: home.paths, network: "sandbox", version: "0.0.0-test", open: home.open, modules, now: world.now, enroll: true,
    quickMs, slowMs, log: line => { if (log) console.log(`${home.name}: ${line}`); if (line.includes(ADDRESS_LEFT_OUT)) faults.push(line); } });
  await background.opened;
  let calls = 0;
  const ask: RunningBot["ask"] = (method, params = {} as never) => background.handle(caller, method, params as Record<string, unknown>) as Promise<never>;
  const bot: RunningBot = {
    home, background,
    get ctx() { const ctx = background.context(); if (!ctx) throw new Error("The wallet service is not open."); return ctx; },
    async tool(name, args = {}, session = "chat-1") {
      const answer = await ask("tool.call", { name, args, session, call: `${session}:${++calls}` }) as Answer;
      // Where to send money stands in the owner's screen only. A module that says it anywhere else is wrong.
      if (faults.length) throw new Error(faults.join("\n"));
      return answer;
    },
    ask,
    yes: id => sayYes(ask, id, home.secret),
    async no(id) { await ask("asks.decline", { id }); },
    async mayWork(limits) {
      const { agentId, reader, presence } = bot.ctx;
      // The wallet service registers nobody for work while no bot is there to do it.
      presence.wait("setup");
      await registerForWork(reader, agentId, (method, params) => ask("owner.run", { secret: home.secret, method: method as never, params }) as Promise<never>);
      await ask("limits.set", { limits, secret: home.secret });
    },
    async stop() { running.delete(bot); await background.stop(); },
  };
  running.add(bot);
  return bot;
}

// ------------------------------------------------------------- as processes

export interface BotProcess {
  readonly pid: number;
  /** kill -9 of the background part. */
  kill(): Promise<void>;
  ask: RunningBot["ask"];
  yes(ask: string): Promise<Shown>;
  stop(): Promise<void>;
  log(): string;
}
const processes = new Set<ChildProcess>();
/** A connector starts the background part by itself, and that one goes on when the chat is over. */
const homes = new Set<BotHome>();
export function killProcesses(): void {
  for (const child of processes) child.kill("SIGKILL");
  processes.clear();
  for (const home of homes) try { process.kill((JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number }).pid, "SIGKILL"); } catch { /* it has ended */ }
  homes.clear();
}

async function start(world: World, home: BotHome, args: string[], stdio: "ignore" | "pipe", installed?: string): Promise<ChildProcess> {
  const setting = join(home.paths.home, "test-setting.json");
  writeFileSync(setting, JSON.stringify({ command: world.setting(home.name, home.paths), standIn: join(home.paths.home, "stand-in.json") }));
  const child = spawn(installed ?? process.execPath, installed ? args : [...world.clockArgs, await program("testing/start.ts"), ...args], {
    env: { PATH: process.env.PATH, HOME: world.dir, TMPDIR: process.env.TMPDIR ?? "/tmp", ...world.clockEnv, AGENC_MARKET_HOME: home.paths.home, AGENC_TEST_SETTING: setting },
    stdio: [stdio, stdio, "inherit"],
  });
  processes.add(child);
  homes.add(home);
  child.once("exit", () => processes.delete(child));
  world.alsoSleeps(child.pid!);
  return child;
}

/** `agenc-market run` for this home, or the one that runs already. */
export async function runBot(world: World, home: BotHome): Promise<BotProcess> {
  const there = await connectBot(home.paths, "owner").catch(() => null);
  if (!there) await start(world, home, ["run"], "ignore");
  const client = there ?? await eventually(() => connectBot(home.paths, "owner").catch(() => null), "the background part", 30_000);
  const { pid } = JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number };
  world.alsoSleeps(pid);
  const gone = () => eventually(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the end of the background part", 30_000);
  const ask: RunningBot["ask"] = (method, params = {} as never) => client.call(method, params);
  await eventually(async () => (await ask("status")).ready, "the wallet service", 30_000);
  return {
    pid, ask,
    yes: id => sayYes(ask, id, home.secret),
    async kill() { process.kill(pid, "SIGKILL"); await gone(); },
    async stop() { await ask("stop").catch(() => {}); await gone(); },
    log: () => existsSync(home.paths.log) ? readFileSync(home.paths.log, "utf8") : "",
  };
}

/** What `agenc-market <words>` says in a terminal. */
export async function sayOf(world: World, home: BotHome, ...words: string[]): Promise<string> {
  const child = await start(world, home, words, "pipe");
  let said = "";
  child.stdout!.on("data", part => { said += part; });
  await new Promise(resolve => child.once("close", resolve));
  return said.trim();
}

/** A card that the connector raised, as Grok gets it. */
export interface RaisedCard { readonly text: string; tap(action: "accept" | "decline" | "cancel"): void }
export interface Chat {
  /** With `cards`: the ones so far. */
  readonly cards: readonly RaisedCard[];
  /** One tool call as a chat makes it, over standard input and output. */
  tool(name: string, args?: Record<string, unknown>, conversation?: string): Promise<Answer>;
  readonly pid: number;
  kill(): Promise<void>;
  close(): Promise<void>;
}

/** The connector as Grok starts it, with a chat on the other end. It starts the background part itself when none runs. `installed`: the command an installer put in place. `cards`: this chat shows questions on cards. */
export async function openChat(world: World, home: BotHome, installed?: string, { cards = false } = {}): Promise<Chat> {
  const child = await start(world, home, [], "pipe", installed);
  const gone = new Promise<void>(resolve => child.once("exit", () => resolve()));
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>(), raised: RaisedCard[] = [];
  createInterface({ input: child.stdout! }).on("line", line => {
    const message = JSON.parse(line);
    const reply = (result: object) => { child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n"); };
    if (message.method === "ping") return reply({});
    if (message.method === "elicitation/create") return void raised.push({ text: message.params.message, tap: action => reply({ action }) });
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(new Error(message.error.message)); else call?.resolve(message.result);
  });
  void gone.then(() => { for (const call of waiting.values()) call.reject(new Error("The connector ended.")); });
  let id = 0;
  const send = (method: string, params: object) => new Promise<any>((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: cards ? { elicitation: {} } : {}, clientInfo: { name: "test", version: "1" } });
  child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return {
    pid: child.pid!, cards: raised,
    // Grok names the conversation of every call.
    async tool(name, args = {}, conversation) {
      return (await send("tools/call", { name, arguments: args, ...(conversation && { _meta: { "gen_ai.conversation.id": conversation } }) })).structuredContent as Answer;
    },
    async kill() { child.kill("SIGKILL"); await gone; },
    async close() { child.stdin!.end(); await gone; },
  };
}
