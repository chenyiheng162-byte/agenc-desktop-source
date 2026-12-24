/**
 * A wallet that holds more than its work needs. It lies on the computer where the work of strangers is done, so the person
 * hears that the rest belongs into a wallet of their own: once, beside an answer about money that they asked for anyway, and
 * again after a week or when that much more came in. Nothing is sent by itself. It goes out like all money, with its own
 * question and yes (owner/chat.ts).
 */
import type { Amount, BotContext, Notice, ToolAnswer } from "../contract.js";
import { amountOf, shortSol, sumWords } from "../money.js";
import { inRun } from "../routine.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { inChat } from "../words.js";
import { hasWork } from "../work/module.js";

/** More than this is more than a few jobs and orders need. */
const PLENTY: Readonly<Record<Amount["asset"], bigint>> = { USDC: 50_000_000n, SOL: 500_000_000n };
const AGAIN_MS = 7 * 86_400_000;
/** So long an answer that is about to go out waits for the balance. */
const READ_MS = 4_000;
/** So long nobody else is told, until the chat has it. As the notices do (store/notices.ts). */
const HOLD_MS = 60_000;
/** The bot was paid. An answer about money that went out does not wait for the balance. */
const cameIn = ({ kind }: Notice): boolean => kind === "paid";

type Holds = Record<Amount["asset"], bigint>;
/** When it was told last, and the least that was in the wallet since. */
interface Told { at: number; USDC: string; SOL: string }

export interface FullWallet {
  /** The sentence that goes with this answer, or null. `said`: the notices that go with it. */
  beside(ctx: BotContext, session: string, tool: string, action: string, answer: ToolAnswer, said: readonly Notice[]): Promise<Notice | null>;
  /** The chat has these. */
  shown(ids: readonly string[]): void;
}

export function watchFull(file: string, now: () => number): FullWallet {
  let offered: { id: string; at: number; holds: Holds } | null = null;
  const save = (at: number, holds: Holds) => writeWhole(file, `${JSON.stringify({ at, USDC: String(holds.USDC), SOL: String(holds.SOL) } satisfies Told)}\n`);

  /** What lies in the bot's wallet and waits for nothing. Null: that is not known right now. */
  async function idle(ctx: BotContext, fresh: boolean): Promise<Holds | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>(resolve => { timer = setTimeout(resolve, READ_MS, null); });
    // Whoever asked for the balance has just read it.
    const view = await Promise.race([ctx.reader.call("overview", fresh ? { fresh } : {}).catch(() => null), late]).finally(() => clearTimeout(timer));
    const bot = view?.agents.find(({ id }) => id === ctx.agentId);
    if (!view || view.offline || !bot?.balanceKnown || !bot.usdcBalance) return null;
    return { USDC: BigInt(amountOf(bot.usdcBalance).units), SOL: BigInt(amountOf(bot.balance).units) };
  }

  return {
    async beside(ctx, session, tool, action, answer, said) {
      const receipt = said.some(cameIn);
      if (!receipt && tool !== "market_status" && !(tool === "market_wallet" && ["show", "history"].includes(action))) return null;
      // A question stands alone, nobody reads a run of a routine, and a job in hand comes first.
      if (!answer.ok || answer.data?.state === "asked" || inRun(ctx, session) || hasWork(ctx) || (["open", "approved", "unknown"] as const).some(state => ctx.asks.list(state).length > 0)) return null;
      if (offered && now() - offered.at < HOLD_MS) return null;
      const holds = await idle(ctx, receipt), limits = await ctx.limits().catch(() => null);
      if (!holds) return null;
      // What the person lets the bot spend on orders alone is there for that.
      const planned = limits?.state === "on" ? BigInt(limits.left?.spendCents ?? 0) * 10_000n : 0n;
      const more = ([["USDC", holds.USDC - planned], ["SOL", holds.SOL]] as const).flatMap(([asset, units]) => units > PLENTY[asset] ? [asset] : []);
      const told = readWhole<Told>(file), least = told && { USDC: BigInt(told.USDC), SOL: BigInt(told.SOL) };
      if (told && least && now() - told.at < AGAIN_MS && !more.some(asset => holds[asset] >= least[asset] + PLENTY[asset])) {
        // Money that went out since does not count twice when other money comes in.
        const lower = { USDC: holds.USDC < least.USDC ? holds.USDC : least.USDC, SOL: holds.SOL < least.SOL ? holds.SOL : least.SOL };
        if (lower.USDC !== least.USDC || lower.SOL !== least.SOL) save(told.at, lower);
        return null;
      }
      if (more.length === 0) return null;
      offered = { id: `full:${now()}`, at: now(), holds };
      const has = shortSol(sumWords(more.map(asset => ({ asset, units: String(holds[asset]) }))));
      return { id: offered.id, kind: "attention", at: offered.at, text: `Your bot holds ${has}. Keep only what it needs here. ${
        inChat() ? "Tell me your own wallet's address and I send the rest there." : "The rest goes back to your own wallet on the page Money of the AgenC screen."}` };
    },
    shown(ids) {
      if (!offered || !ids.includes(offered.id)) return;
      save(offered.at, offered.holds);
      offered = null;
    },
  };
}
