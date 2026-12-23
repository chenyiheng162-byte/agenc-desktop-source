/**
 * A chat of a person with a bot in a test world: what the model calls, and what the person answers after they read a
 * question. `CHAT_PRINT=1` prints the whole conversation.
 */
import { SOON_MS } from "../background/chat.js";
import type { BotModule } from "../contract.js";
import { MODULES } from "../registry.js";
import { startBot, type RunningBot } from "./bot.js";
import type { BotHome, HomeOptions, World } from "./world.js";

export type Answer = Awaited<ReturnType<RunningBot["tool"]>>;
/** What an answer says to the model: its text, or why it did not work. */
export const wordsOf = (answer: object): string => (answer as { text?: string }).text ?? (answer as { message: string }).message;

export interface Conversation {
  /** One tool call of the model. */
  talk(name: string, args?: Record<string, unknown>): Promise<Answer>;
  /** What the person writes after they read the question. */
  yes(ask: string): Promise<Answer>;
  no(ask: string): Promise<Answer>;
}

/** One conversation. Every call goes through `tool`, in this process or over the pipe of a connector. */
export function conversation(world: World, tool: (name: string, args: Record<string, unknown>) => Promise<Answer>, name = "chat"): Conversation {
  const talk = async (what: string, args: Record<string, unknown> = {}) => {
    const answer = await tool(what, args);
    if (process.env.CHAT_PRINT) console.log(`\n${name} >>> ${what} ${JSON.stringify(args)}\n${answer.ok ? "" : `(${answer.error}, ${answer.again}) `}${wordsOf(answer)}\n    ${JSON.stringify(answer.data ?? {}).slice(0, 1_500)}`
      + (answer.notices ?? []).map(notice => `\n    NOTICE ${notice.text}`).join(""));
    return answer;
  };
  const says = async (ask: string, answer: "yes" | "no") => { await world.sleep(SOON_MS + 1_000); return talk("market_answer", { ask, answer }); };
  return { talk, yes: ask => says(ask, "yes"), no: ask => says(ask, "no") };
}

/** Conversations with a bot whose background part runs in this process. */
export const chatWith = (world: World, bot: RunningBot, session = "chat-1"): Conversation =>
  conversation(world, (name, args) => bot.tool(name, args, session), session);

/** A computer where nobody set anything up, after the first message, with what the person sent to it. */
export async function newBot(world: World, money: { sol?: number; usdc?: number } = {}, options: HomeOptions & { name?: string; modules?: readonly BotModule[] } = {}):
  Promise<{ home: BotHome; bot: RunningBot } & Conversation> {
  const home = world.newHome(options);
  const bot = await startBot(world, home, options.modules ?? MODULES);
  const chat = chatWith(world, bot);
  await chat.talk("market_status");
  if (money.sol) await world.market.fund(home.config.bot, money.sol);
  if (money.usdc) await world.market.fundUsdc(home.config.bot, money.usdc);
  return { home, bot, ...chat };
}
