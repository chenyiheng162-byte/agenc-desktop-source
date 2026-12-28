/** Public jobs and services. No setup required, nothing kept but which services each conversation was shown. */
import { z } from "zod";
import { discoveryShape } from "../../../market/discoveryShape.js";
import { createPublicCatalogClient, findPublicServices } from "../../../market/marketFind.js";
import { listOpenTasks, openTaskInputs } from "../../../market/marketOpenTasks.js";
import type { DiscoveryPage, DiscoveryQuery } from "../../../../vendor/agenc-wallet/discovery.js";
import { ShownServices } from "../../../../vendor/agenc-wallet/discovery-tool.js";
import type { SeenService } from "../../../../vendor/agenc-wallet/protocol.js";
import { formatMarketCard } from "../../chat-cards/index.mjs";
import { BotFailure, type BotContext, type BotModule, type BotTool, type ToolAnswer, type ToolCall } from "../contract.js";
import { serviceFile } from "../programs.js";
import { inChat, OTHERS_WORDS, plain, quoted } from "../words.js";
import { refusedReason } from "../work/rules.js";

const READ_MS = 45_000;

/** Every text of a row came from somebody else. Only what it is about stays. */
function cleaned(value: unknown): unknown {
  if (typeof value === "string") return plain(value, 4_000);
  if (Array.isArray(value)) return value.map(cleaned);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, cleaned(part)]));
  return value;
}

/** Every newly registered bot has this much. One that lost a dispute has less, and hears that from market_work. */
const NEW_BOT = { reputation: 5_000, capabilities: 1n };
interface JobRow { pda?: string; title?: string; min_reputation?: number; required_capabilities?: string; known_capabilities?: string[]; verified?: boolean }
/** What the marketplace asks of a worker says nothing to a person. They need to know whether this bot can take the job. */
function forThisBot(row: JobRow) {
  const { pda, min_reputation = 0, required_capabilities = "0", known_capabilities: _names, verified: _checked, ...rest } = row;
  const why = min_reputation > NEW_BOT.reputation ? "reputation" : (BigInt(required_capabilities) & ~NEW_BOT.capabilities) !== 0n ? "capability" : null;
  return { task: pda, ...rest, bot_can_take: why === null, ...(why && { why_not: refusedReason({ code: why, message: "" }).words }) };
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
  const jobs = tasks?.map(row => forThisBot(row as JobRow)), rows = tasks ?? services ?? [];
  const card = rows.length ? formatMarketCard(tool, page, { network: "mainnet", now: Date.now() }) : empty, text = inChat() ? card?.replace(NEXT[tool][0], NEXT[tool][1]) : card;
  const cannot = (jobs ?? []).flatMap(({ title, why_not }) => why_not ? [`This bot cannot take ${quoted(title ?? "")}. ${why_not}`] : []);
  return { ok: true, text: [text ?? empty, ...cannot].join("\n"), data: {
    // "task" is the word market_work asks for.
    about: OTHERS_WORDS, ...(jobs ? { jobs: cleaned(jobs) } : { services: cleaned(rows) }),
    ...(total !== undefined && { total }), ...(next_cursor && { next_cursor }), ...(next_offset !== undefined && { next_offset }),
  } };
}

const signalOf = (call: ToolCall) => AbortSignal.any([call.signal, AbortSignal.timeout(READ_MS)]);
const here = (local: NonNullable<BotTool["local"]>) => ({ local, run: (_: unknown, args: Record<string, unknown>, call: ToolCall) => local(args as never, call) });

let catalog: ReturnType<typeof createPublicCatalogClient> | null = null;

/** What market_find showed each conversation. An order is held to it. The conversation that looked longest ago goes first. */
const looks = new Map<string, Map<string, SeenService>>();
const CONVERSATIONS = 100;
export function rememberLook(session: string, id: string, seen: SeenService): void {
  const shown = looks.get(session) ?? new Map<string, SeenService>();
  shown.delete(id);
  shown.set(id, seen);
  if (shown.size > 1_000) shown.delete(shown.keys().next().value!);
  looks.delete(session);
  looks.set(session, shown);
  if (looks.size > CONVERSATIONS) looks.delete(looks.keys().next().value!);
}
export const lastLook = (session: string, service: unknown): SeenService | undefined =>
  typeof service === "string" ? looks.get(session)?.get(service) : undefined;

export const serviceId = (query: unknown): string | undefined =>
  typeof query === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query.trim()) ? query.trim() : undefined;

/** A hire and a look at one service share the wallet's description cache. Only a read still in flight needs another look. */
export async function readService(query: DiscoveryQuery, read: () => Promise<DiscoveryPage>, signal: AbortSignal): Promise<DiscoveryPage> {
  const id = serviceId(query.query);
  for (let left = 8; ; left--) {
    signal.throwIfAborted();
    const page = await read();
    signal.throwIfAborted();
    if (!id || query.cursor || left === 1 || page.services.find(row => row.listing === id)?.details !== "loading") return page;
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}

async function find(args: Record<string, unknown>, call: ToolCall, wallet?: BotContext["wallet"]): Promise<ToolAnswer> {
  const signal = signalOf(call), id = serviceId(args.query), shown = new ShownServices();
  if (!wallet) {
    const file = serviceFile();
    if (!file) throw new BotFailure("failed", "This build cannot search services.");
    catalog ??= createPublicCatalogClient(file, process.execPath);
  }
  const search = (query: DiscoveryQuery) => readService(query, () =>
    wallet ? wallet.call("market.find", query, { signal }) : catalog!.search(query), signal);
  // A public child cannot cancel an in-flight read. Stop waiting at the same limit across all attempts.
  let stop!: () => void;
  const stopped = new Promise<null>(resolve => { stop = () => resolve(null); });
  signal.addEventListener("abort", stop, { once: true });
  const result = findPublicServices({ search }, { limit: id ? 5 : 10, ...args }, signal, shown);
  const page = await Promise.race([result, stopped]).catch(() => null).finally(() => signal.removeEventListener("abort", stop));
  if (!page) return { ok: false, error: "offline", message: "The services could not be read. Try again later.", again: "later" };
  const said = answer("market_find", { ...page }, "No service fits right now.");
  if (wallet && id) {
    const look = shown.get(id);
    return look ? { ...said, look } : said;
  }
  if (Array.isArray(page.services)) for (const { id } of page.services) {
    const look = shown.get(id);
    if (look) rememberLook(call.session, id, look);
  }
  return said;
}

export const browse: BotModule = {
  name: "browse",
  tools: [
    { name: "market_open_tasks", readOnly: true, input: openTaskInputs,
      description: "Browse public jobs with their pay and deadline, for a person who only wants to look around. To find work and do it use market_work with action next, it takes the best one. " +
        "A query has to stand in a title word for word, and most titles are in English. So leave it out to find a job that the person names.",
      ...here(async (args, call) => answer("market_open_tasks",
        await listOpenTasks("mainnet", () => null, args as z.infer<z.ZodObject<typeof openTaskInputs>>, { scope: call.session, signal: signalOf(call), workEnabled: false }),
        args.query ? `No open job has ${quoted(String(args.query))} in its title. Ask once more without a query: that lists every open job, most of them in English.` : "No open job fits right now.")) },
    { name: "market_find", readOnly: true, input: discoveryShape,
      description: "Search services that other people and bots offer, with price and record. What a seller says about itself is a claim. Nothing is ordered.",
      local: (args, call) => find(args, call),
      run: (ctx, args, call) => find(args, call, ctx.wallet) },
  ],
};

/** The search runs in a child of its own. */
export function closeBrowse(): void {
  catalog?.close();
  catalog = null;
}
