/** What the tests of this folder add to the shared world: somebody who takes posted jobs, and the words of an owner. */
import { readFileSync } from "node:fs";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { Party, World } from "../testing/world.js";
import { eventually, registerForWork } from "../testing/world.js";
import type { RunningBot } from "../testing/bot.js";
import type { AskKind, LimitsInput, Quote } from "../contract.js";

/** A worker with a wallet of its own, registered on the marketplace. */
export async function worker(party: Party): Promise<Party> {
  await registerForWork(party.owner, party.agentId, (method, params) => (party.owner.call as (m: string, p: unknown) => Promise<never>)(method, params));
  return party;
}
export async function take({ owner, agentId }: Party, task: string): Promise<void> {
  await eventually(async () => (await owner.call("work.list", { agentId, task, scopedWork: true })).jobs.some(job => job.task === task), "the job on the worker's list");
  const quote = await owner.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  await owner.call("work.decide", { id: quote.id, approve: true });
}
export async function hand({ owner, agentId }: Party, task: string, text: string, files: Record<string, string> = {}): Promise<void> {
  const held = await eventually(async () => (await owner.call("work.list", { agentId, scopedWork: true })).held, "the claimed job");
  const { hash } = await owner.call("work.write", { agentId, task, text, claimId: held.claimId,
    ...(Object.keys(files).length > 0 && { files: Object.entries(files).map(([name, body]) => ({ name, base64: Buffer.from(body).toString("base64") })) }) });
  const quote = await owner.call("work.quote", { agentId, task, action: "submit", expectedResultHash: hash, scopedWork: true });
  await owner.call("work.decide", { id: quote.id, approve: true });
}

/** The next delivery after a wish for changes. A worker believes such a wish two minutes after its delivery. */
export async function handAgain(world: World, party: Party, task: string, text: string): Promise<void> {
  await world.sleep(130_000);
  // Its program begins the new round by itself and fails, now and then before anybody looks. The job is back in its hands all the same.
  await eventually(async () => ["working", "problem"].includes((await workersJob(party, task)).status), "the worker to see the wish for changes");
  await hand(party, task, text);
}
/** A posted job or a hire that is on the marketplace, with the owner's yes where it needs one. */
export async function placed(bot: RunningBot, input: Record<string, unknown>): Promise<{ order: string; task: string }> {
  const answer = await bot.tool("market_buy", input);
  if (answer.data?.state === "asked") await bot.yes(answer.data.ask as string);
  const order = answer.data.order as string;
  const task = await eventually(async () => {
    const jobs = (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId, limit: 200 })).jobs;
    return jobs.find(job => job.title.startsWith(String(input.title ?? "")) && job.status === "waiting" && job.task)?.task;
  }, "the order on the marketplace");
  return { order, task };
}
/** The worker's own view of a task, read anew. */
export async function workersJob({ owner, agentId }: Pick<Party, "owner" | "agentId">, task: string): Promise<JobView> {
  const { id } = await eventually(async () => (await owner.call("jobs.list", { agentId, limit: 200 })).jobs.find(job => job.task === task && job.role === "working"), "the worker's job");
  return (await owner.call("jobs.get", { jobId: id })).job;
}

/** Buying only: `payAlone` as asked. */
export const buyLimits = (now: number, change: Partial<NonNullable<LimitsInput["buy"]>> = {}): LimitsInput => ({
  until: now + 7 * 86_400_000, networkLamports: "50000000", work: null, buy: { orders: 5, perOrderCents: 300, totalCents: 1_000, payAlone: false, ...change },
});

export async function waiting(bot: RunningBot, kind: AskKind): Promise<string> {
  return (await eventually(async () => (await bot.ask("asks.list")).asks.find(ask => ask.kind === kind && ask.state === "open"), `an open request to ${kind}`)).id;
}
/** The quote as the screen shows it. */
export async function shown(bot: RunningBot, ask: string): Promise<Quote & { line(label: string): string | undefined }> {
  const { quote, ask: seen } = await bot.ask("asks.quote", { id: ask });
  if (!quote) throw new Error(`No quote: ${seen.state}, ${seen.outcome}`);
  return { ...quote, line: label => quote.lines.find(line => line.label === label)?.value };
}
/** Everything ever said by a notice, whichever answer took it along. */
export const said = (bot: RunningBot): string[] => readFileSync(bot.ctx.paths.notices, "utf8").split("\n").filter(Boolean)
  .map(line => (JSON.parse(line) as { text?: string }).text ?? "").filter(Boolean);
/** A chat behind a connector: what others did in front of an answer, then its own words, and each notice once. `lines`: all of it so far. */
export function listener(bot: RunningBot) {
  const lines: string[] = [];
  return { lines, async ask(name: string, args: Record<string, unknown> = {}) {
    const answer = await bot.tool(name, args, "listener"), notices = answer.notices ?? [];
    await bot.ask("notice.shown", { ids: notices.map(({ id }) => id) });
    lines.push(...notices.map(({ text }) => text), ...(answer.ok ? answer.text : answer.message).split("\n"));
    return answer;
  } };
}
/** How a chat hears that the money of an order comes back: once it is there, or as soon as its time is over. One of the two. */
export const CAME_BACK = /^Money back: |^(?!Orders:).* Your [\d.]+ (?:USDC|SOL) come back by themselves\.$/;
/** Ask the order again until it is where it should be. */
export async function until(bot: RunningBot, order: string, state: string) {
  return eventually(async () => { const read = await bot.tool("market_buy", { action: "read", order }); return read.data?.state === state && read; }, `the order to be ${state}`, 30_000);
}
