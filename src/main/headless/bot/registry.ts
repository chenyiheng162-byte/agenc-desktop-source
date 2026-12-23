/** The modules of the headless Market, and the one place where a tool call becomes an answer for a chat. */
import { z } from "zod";
import { WalletClientError } from "../../../vendor/agenc-wallet/socket-client.js";
import { answerOf, failed } from "./answers.js";
import { BotFailure, CANNOT_APPROVE, THEY_DECIDE, TOOL_MS, type BotContext, type BotModule, type BotTool, type ToolAnswer, type ToolCall } from "./contract.js";
import { browse } from "./browse/module.js";
import { status } from "./status/module.js";
import { module as work } from "./work/module.js";
import { module as buy } from "./buy/module.js";
import { module as sell } from "./sell/module.js";
import { module as owner } from "./owner/module.js";
import { inChat, LEFT_OUT, safeAnswer, short } from "./words.js";

/** In the order a chat sees their tools. */
export const MODULES: readonly BotModule[] = [browse, status, work, buy, sell, owner];

export function toolsOf(modules: readonly BotModule[] = MODULES): BotTool[] {
  return modules.flatMap(module => module.tools);
}

export { answerOf };
export const describeTool = (tool: BotTool) => `${tool.description.trim()} ${inChat() ? THEY_DECIDE : CANNOT_APPROVE}`;

/** In the log when a module's words asked for money next to an address. Tests fail on it. */
export const ADDRESS_LEFT_OUT = "an address was left out of an answer that asks for money";

/** Runs one tool. It never throws, and it never takes longer than a chat waits. */
export async function runTool(tool: BotTool, ctx: BotContext, args: unknown, call: ToolCall): Promise<ToolAnswer> {
  const said = await answerFor(tool, ctx, args, call);
  if (tool.addresses) return said;
  const answer = safeAnswer(said);
  if (JSON.stringify(answer).includes(LEFT_OUT) && !JSON.stringify(said).includes(LEFT_OUT)) ctx.log(`${tool.name}: ${ADDRESS_LEFT_OUT}`);
  return answer;
}

async function answerFor(tool: BotTool, ctx: BotContext, args: unknown, call: ToolCall): Promise<ToolAnswer> {
  const input = z.object(tool.input).strict().safeParse(args ?? {});
  if (!input.success) {
    const issue = input.error.issues[0];
    return failed("bad_input", `${tool.name}: ${[issue?.path.join("."), issue?.message].filter(Boolean).join(": ")}`, "now");
  }
  const limit = AbortSignal.timeout(TOOL_MS);
  const signal = AbortSignal.any([call.signal, ctx.signal, limit]);
  let stop!: () => void;
  const stopped = new Promise<ToolAnswer>(resolve => {
    stop = () => resolve(failed("unknown_outcome", tool.readOnly ? "This took too long. Try again."
      : "This takes longer than usual. It goes on by itself. Do not repeat it, ask for the status.", "later"));
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    const answer = await Promise.race([tool.run(ctx, input.data, { ...call, signal }).catch(error => {
      if (!(error instanceof BotFailure || error instanceof WalletClientError)) ctx.log(`${tool.name}: ${(error as Error)?.stack ?? error}`);
      return answerOf(error);
    }), stopped]);
    return answer.ok ? { ...answer, text: short(answer.text, tool.maxText) } : answer;
  } finally { signal.removeEventListener("abort", stop); }
}
