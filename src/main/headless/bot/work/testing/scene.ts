/** For the journeys of paid work: a bot that may take jobs, a buyer, and short words for what a test does and counts. */
import { expect } from "vitest";
import type { BotModule, LimitsInput } from "../../contract.js";
import { killProcesses, startBot, stopBots, type RunningBot } from "../../testing/bot.js";
import { eventually, sampleLimits, startWorld, type BotHome, type Party, type World } from "../../testing/world.js";
import { module } from "../module.js";

const log = !!process.env.BOT_LOG;

export interface Scene {
  world: World; buyer: Party; home: BotHome; bot: RunningBot;
  work(action: string, more?: object, session?: string): ReturnType<RunningBot["tool"]>;
  /** How many of the bot's transactions of each kind the chain took. */
  once(...steps: [string, number][]): Promise<void>;
  /** The states of the bot's jobs, in the order they happened. */
  states(): string[];
  /** Every step that was begun has its end. */
  closed(): void;
  notice(kind: string): Promise<string>;
  /** Every clock jumps, the way a computer sleeps, and the background part notices. */
  sleep(ms: number): Promise<void>;
  /** The background part ends and starts again on the same files. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export async function scene({ slow = false, mainUsdc = 0, mainSol, limits = {}, money = { sol: 0.4, usdc: 5 }, mayWork = true, hours = 24, modules = [module] }: { /** The wallet service looks as seldom as in production. */ slow?: boolean; mainUsdc?: number; mainSol?: number; modules?: readonly BotModule[]; hours?: number; limits?: Partial<LimitsInput>; money?: { sol: number; usdc?: number }; mayWork?: boolean } = {}): Promise<Scene> {
  const world = await startWorld({ keepLogs: log, ...(slow && { pollMs: 60_000, tickMs: 60_000, stepMs: 15_000 }) });
  const [buyer, home] = await Promise.all([world.party("buyer", { sol: 3, usdc: 50 }), world.enrolledHome({ ...money, mainUsdc, ...(mainSol !== undefined && { mainSol }) })]);
  // The buyer's agent may pay for its own decisions.
  await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
  const start = () => startBot(world, home, modules, { log });
  const events = (type: string) => self.bot.ctx.events.since(0, 1000).filter(event => event.type === type);
  const self: Scene = {
    world, buyer, home, bot: await start(),
    work: (action, more = {}, session) => self.bot.tool("market_work", { action, ...more }, session),
    async once(...steps) { for (const [step, count] of steps) expect(await world.market.count(step, "bot"), step).toBe(count); },
    states: () => events("work").map(event => (event as unknown as { state: string }).state),
    closed() {
      const steps = events("step") as unknown as { op: string; state: string }[];
      for (const { op } of steps) expect(["done", "failed"], op).toContain(steps.filter(step => step.op === op).at(-1)!.state);
    },
    async notice(kind) {
      const seen = await eventually(async () => {
        const said = (await self.bot.tool("market_work", { action: "list" }, "listener")).notices ?? [];
        await self.bot.ask("notice.shown", { ids: said.map(notice => notice.id) });
        return said.find(notice => notice.kind === kind);
      }, `a notice about ${kind}`, 30_000);
      return seen.text;
    },
    async sleep(ms) { await world.sleep(ms); await self.bot.background.woke(ms); },
    async restart() { await self.bot.stop(); self.bot = await start(); await eventually(() => self.bot.background.context(), "the bot to be back"); },
    async close() { await stopBots(); killProcesses(); await world.close(); },
  };
  if (mayWork) await self.bot.mayWork(sampleLimits(world.now(), { until: world.now() + hours * 3_600_000, ...limits }));
  return self;
}
