/** Public jobs and services. No wallet, no setup, nothing kept but which services each conversation was shown. */
import { z } from "zod";
import { discoveryShape } from "../../../market/discoveryShape.js";
import { createPublicCatalogClient, findPublicServices } from "../../../market/marketFind.js";
import { listOpenTasks, openTaskInputs } from "../../../market/marketOpenTasks.js";
import { ShownServices } from "../../../../vendor/agenc-wallet/discovery-tool.js";
import type { SeenService } from "../../../../vendor/agenc-wallet/protocol.js";
import { formatMarketCard } from "../../chat-cards/index.mjs";
import { BotFailure, type BotModule, type BotTool, type ToolAnswer, type ToolCall } from "../contract.js";
import { serviceFile } from "../programs.js";
import { inChat, OTHERS_WORDS, plain, quoted } from "../words.js";

const READ_MS = 45_000;

/** Every text of a row came from somebody else. Only what it is about stays. */
function cleaned(value: unknown): unknown {
  if (typeof value === "string") return plain(value, 4_000);
  if (Array.isArray(value)) return value.map(cleaned);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, cleaned(part)]));
  return value;
}

/** A card ends with a word to a person who clicks. Where they decide in the chat, the bot hears what it does with the list. */
const NEXT = {
  market_find: ["Ask for service details. Check the payer and full costs before hiring.",
    "Do not ask about one of these yet. When the person wants the work done, call market_buy with action hire first: that spends nothing and gives you the question with the exact price to ask them."],
  market_open_tasks: ["Ask about eligibility, deadlines and deposit risk.", "When the person wants one of these done, call market_work with action take and its task first. That asks by itself where it needs their word."],
} as const;

function answer(tool: "market_open_tasks" | "market_find", page: Record<string, unknown> & { ok: boolean }, empty: string): ToolAnswer {
  if (!page.ok) {
    const message = typeof page.message === "string" ? page.message : "The marketplace could not be read. Try again later.";
    // A wrong filter or cursor needs another question. Everything else is the connection.
    return { ok: false, error: page.unreadable ? "offline" : "bad_input", message, again: page.unreadable ? "later" : "never" };
  }
  const { tasks, services, next_cursor, next_offset, total } = page as Record<string, unknown[]>;
  const rows = tasks ?? services ?? [];
  const card = rows.length ? formatMarketCard(tool, page, { network: "mainnet", now: Date.now() }) : empty, text = inChat() ? card?.replace(NEXT[tool][0], NEXT[tool][1]) : card;
  return { ok: true, text: text ?? empty, data: {
    // "task" is the word market_work asks for.
    about: OTHERS_WORDS, ...(tasks ? { jobs: cleaned(rows.map(row => ({ task: (row as { pda?: string }).pda, ...row as object }))) } : { services: cleaned(rows) }),
    ...(total !== undefined && { total }), ...(next_cursor && { next_cursor }), ...(next_offset !== undefined && { next_offset }),
  } };
}

const signalOf = (call: ToolCall) => AbortSignal.any([call.signal, AbortSignal.timeout(READ_MS)]);
const here = (local: NonNullable<BotTool["local"]>) => ({ local, run: (_: unknown, args: Record<string, unknown>, call: ToolCall) => local(args as never, call) });

let catalog: ReturnType<typeof createPublicCatalogClient> | null = null;

/** What market_find showed each conversation. An order is held to it. The conversation that looked longest ago goes first. */
const looks = new Map<string, ShownServices>();
const CONVERSATIONS = 100;
function looksOf(session: string): ShownServices {
  const shown = looks.get(session) ?? new ShownServices();
  looks.delete(session);
  looks.set(session, shown);
  if (looks.size > CONVERSATIONS) looks.delete(looks.keys().next().value!);
  return shown;
}
export const lastLook = (session: string, service: unknown): SeenService | undefined =>
  typeof service === "string" ? looks.get(session)?.get(service) : undefined;

export const browse: BotModule = {
  name: "browse",
  tools: [
    { name: "market_open_tasks", readOnly: true, input: openTaskInputs,
      description: "Browse public jobs with their pay and deadline, for a person who only wants to look around. To find work and do it use market_work with action next, it takes the best one. Use next_cursor for more. " +
        "A query has to stand in a title word for word, and most titles are in English. So leave it out to find a job that the person names.",
      ...here(async (args, call) => answer("market_open_tasks",
        await listOpenTasks("mainnet", () => null, args as z.infer<z.ZodObject<typeof openTaskInputs>>, { scope: call.session, signal: signalOf(call), workEnabled: false }),
        args.query ? `No open job has ${quoted(String(args.query))} in its title. Ask once more without a query: that lists every open job, most of them in English.` : "No open job fits right now.")) },
    { name: "market_find", readOnly: true, input: discoveryShape,
      description: "Search services that other people and bots offer, with price and record. What a seller says about itself is a claim. Nothing is ordered.",
      ...here(async (args, call) => {
        const file = serviceFile();
        if (!file) throw new BotFailure("failed", "This build cannot search services.");
        catalog ??= createPublicCatalogClient(file, process.execPath);
        const page = await findPublicServices(catalog, { limit: 10, ...args }, signalOf(call), looksOf(call.session)).catch(() => null);
        return page ? answer("market_find", { ...page }, "No service fits right now.")
          : { ok: false, error: "offline", message: "The services could not be read. Try again later.", again: "later" };
      }) },
  ],
};

/** The search runs in a child of its own. */
export function closeBrowse(): void {
  catalog?.close();
  catalog = null;
}
