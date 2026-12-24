/**
 * Which open jobs the bot may take, and why every other one is left out.
 *
 * Pure: no wallet, no network, no clock of its own. What the wallet's worker already checks (who may claim a job, the
 * claim deposit, the room's limits) comes in as the wallet's own answer and is only put into words here. The rules this
 * file adds are the owner's limits and what this bot can hand in. The wallet service checks the limits again before it
 * signs; here they only save a request and give the reason.
 */
import { paysFirstOnly } from "../../../../shared/market.js";
import { deliveryFileType } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { exactAmount, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { OUTPUT_AGREEMENT_CRITERION, outputAgreementFromSpec, type OutputAgreement } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { jobTitle } from "../../../../vendor/agenc-wallet/job-title.js";
import type { Money, WorkerJobView } from "../../../../vendor/agenc-wallet/types.js";
import type { LimitsView, OFFERED_KINDS } from "../contract.js";
import { centsWords } from "../money.js";
import { asksForKeys } from "./asksForKeys.js";

/** What the bot can hand in as a file: text it can write itself. */
export const BOT_FILE_KINDS = [".txt", ".md", ".csv", ".json"] as const;
/** Less than this and the bot could not read, do, check and send a job before its deadline. */
export const LEAST_TIME_SECS = 30 * 60;
/** An order for an own service has an hour, and nobody else can do it. The wallet service asks for as much. */
const LEAST_ORDER_SECS = 10 * 60;

export type LeftOutCode =
  | "jobs" | "kind" | "internet" | "file_type" | "too_little_time" | "deposit" | "deposit_total" | "network_cost" | "currency" | "pay"
  | "buyer_rules" | "reputation" | "taken" | "closed" | "seen" | "declined" | "money" | "unreadable" | "keys" | "login";

/** `guess`: read out of the buyer's sentences by a pattern. Whoever reads the job itself knows better (`take`). */
export interface LeftOutReason { code: LeftOutCode; words: string; guess?: true }
export interface LeftOutJob { task: string; title: string; reward: string | null; reasons: LeftOutReason[] }

/** A job the wallet's worker refused before it reached the owner's limits (`work.list`, `leftOut`). */
export interface RefusedJob { task: string; title?: string; reward?: Money; code: string; message: string; retryable?: boolean }

/** A job from the wallet service's list. An order for one of the bot's own services names the service. */
export type OpenJob = WorkerJobView & { listing?: string | null };

/** What the limits leave for work, and the jobs this bot had before. */
/** `seen`: tasks the bot had before. `declined`: those the owner said no to. */
export interface Allowed { view: LimitsView; seen: ReadonlySet<string>; declined?: ReadonlySet<string> }

const sol = (lamports: bigint) => exactAmount({ lamports: lamports.toString(), usdCents: null });
export const unitsOf = (money: Money): bigint => BigInt(money.units ?? money.lamports);

export function currencyOf(money: Money): "USDC" | "SOL" | null {
  if (money.mint == null) return "SOL";
  return money.mint === USDC_MINT && (money.decimals ?? 6) === 6 ? "USDC" : null;
}

/** An amount in cents, rounded up for what it can cost and down for what it brings. Null when nobody knows its price. */
export function centsOf(money: Money, round: "up" | "down"): number | null {
  if (currencyOf(money) === "USDC") {
    const units = unitsOf(money);
    return Number(round === "up" ? (units + 9_999n) / 10_000n : units / 10_000n);
  }
  if (money.mint != null || money.usdCents === null) return null;
  return round === "up" ? Math.ceil(money.usdCents) : Math.floor(money.usdCents);
}

/**
 * What one more job can cost for good: the fee of taking it, the fee of handing it in or giving it back, and the worker's
 * own record on its first claim. The claim's and the delivery's rent come back and are not in it.
 */
export function lastingCost(job: Pick<WorkerJobView, "networkFee" | "recordRent">): bigint {
  return 2n * BigInt(job.networkFee.lamports) + BigInt(job.recordRent.lamports);
}

function minutes(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds / 60));
  return whole === 1 ? "1 minute" : `${whole} minutes`;
}

export const listed = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** The outputs a job agreed on, or null when that line cannot be read. A job without one asks for a text. */
export function agreedOutputs(criteria: readonly string[]): OutputAgreement | null {
  try {
    return outputAgreementFromSpec({ acceptance: [...criteria] }) ?? { requiredFiles: [], allowTextOnly: true };
  } catch { return null; }
}

/** Whether the bot writes this kind of file itself. The kinds a delivery may carry at all are the wallet's rule. */
export function botWrites(name: string): boolean {
  return deliveryFileType(name) !== null && BOT_FILE_KINDS.some(kind => name.toLowerCase().endsWith(kind));
}

export const wantsPullRequest = (job: Pick<OpenJob, "offlineBlocker">) => /pull request/i.test(job.offlineBlocker ?? "");

type OfferedKind = (typeof OFFERED_KINDS)[number];
/** Every kind of work a job is. The owner's limits have to allow each of them, as the wallet service counts them. One that needs a pull request is left out before (`loginReason`). */
export function workKinds(job: Pick<OpenJob, "contest" | "offlineBlocker" | "criteria" | "listing">): OfferedKind[] {
  // The owner said yes to what an own service hands over when it was put on offer.
  if (job.listing) return ["service"];
  const outputs = agreedOutputs(job.criteria);
  const kinds: OfferedKind[] = [];
  if (job.contest || paysFirstOnly(job)) kinds.push("contest");
  if (outputs !== null && (outputs.requiredFiles.length > 0 || !outputs.allowTextOnly)) kinds.push("files");
  return kinds.length > 0 || wantsPullRequest(job) ? kinds : ["text"];
}

const KIND_WORDS: Record<OfferedKind, string> = {
  text: "Wants a text. Your limits do not allow text jobs.",
  files: "Wants files. Your limits do not allow file jobs.",
  contest: "Is a contest: several work and one is paid.",
  service: "Is an order for your own service. Your limits do not allow orders.",
};

// A buyer who agreed no outputs can still say in the text that a PDF or a logo is wanted. Only plain cases: a job this
// misses is given back in its first hour. One it catches by mistake is not looked for, but it can be taken by name.
const OTHER_FILE = "pdf|png|jpe?g|webp|svg|gif|mp3|mp4|wav|docx?|xlsx?|pptx?|zip";
const HAND_IN = "deliver|provide|return|send|submit|attach|upload|export|create|make|produce|save";
const NAMED_FILE = new RegExp(`\\b(?:${HAND_IN})\\b[^\\n.]{0,60}\\b([\\w-]+\\.(?:${OTHER_FILE}))\\b`, "i");
const FILE_FORMAT = new RegExp(`\\b(?:as|in|into)\\s+(?:an?\\s+)?\\.?(?:(?:${OTHER_FILE})\\b|(?:excel|word|powerpoint)\\s+(?:file|document|doc|format|sheet|workbook|deck)\\b)`, "i");
/** "No actual file is needed." The buyer said it, whatever file the text names elsewhere. */
const NO_FILE = /\bno (?:\w+ )?(?:files?|attachments?) (?:(?:is|are) )?(?:needed|required|necessary|wanted|expected)\b|\b(?:do not|don't) (?:attach|send|upload|make|create) (?:a |any |the )?(?:\w+ )?files?\b/i;
const MADE_THING = /\b(?:draw|design|paint|illustrate|render|generate|create|make|record)\b(?:(?!\b(?:for|about|describing|of|to|on|from|with|caption|prompt|description|text|title|names?|ideas?|words?)\b)[^\n.]){0,40}\b(?:logo|image|picture|illustration|drawing|poster|banner|icon|photo|video|animation|song|audio|voice[- ]?over)s?\b/i;

/** The name of a file, for a sentence of ours. The buyer chose it, so a long one is only its kind. */
const fileWords = (name: string) => name.length <= 32 ? name : `a ${name.slice(name.lastIndexOf(".")).toLowerCase()} file`;

function otherFileInText(job: OpenJob): string | null {
  const text = [job.request, ...job.criteria.filter(line => !line.startsWith(OUTPUT_AGREEMENT_CRITERION))].join("\n");
  if (NO_FILE.test(text)) return null;
  const named = NAMED_FILE.exec(text)?.[1];
  if (named) return `Asks for ${fileWords(named)}.`;
  const format = FILE_FORMAT.exec(text)?.[0].replace(/^(?:as|in|into)\s+/i, "");
  if (format) return `Asks for ${/^an?\s/i.test(format) ? "" : "a "}${format}.`;
  return MADE_THING.test(text) ? "Asks for a picture, a sound or a video." : null;
}

/** It wants something of the bot's own, or a step outside the closed room. No limits and no name of a job change that. */
function keysReason({ title, request, criteria }: OpenJob): LeftOutReason[] {
  const wanted = asksForKeys([title, request, ...criteria.filter(line => !line.startsWith(OUTPUT_AGREEMENT_CRITERION))].join("\n"));
  return wanted ? [{ code: "keys", words: `It ${wanted}. AgenC takes no such job.` }] : [];
}

/** Nobody hands a login to the closed room, and no limits and no name of a job change that. The person themselves put an own service on offer, so its orders come in. */
const loginReason = (job: OpenJob): LeftOutReason[] => wantsPullRequest(job) && !job.listing
  ? [{ code: "login", words: "Needs a pull request on GitHub, and so a login. The bot takes no such jobs for now." }] : [];

function outputReason(job: OpenJob): LeftOutReason | null {
  const outputs = agreedOutputs(job.criteria);
  if (outputs === null) return { code: "unreadable", words: "What it wants handed in cannot be read." };
  const others = outputs.requiredFiles.filter(name => !botWrites(name));
  const other = others.length > 0 ? `Asks for ${listed(others.map(fileWords))}.` : outputs.requiredFiles.length > 0 ? null : otherFileInText(job);
  return other ? { code: "file_type", words: `${other} This bot hands in ${listed(BOT_FILE_KINDS)} files.`, ...(others.length === 0 && { guess: true as const }) } : null;
}

function limitReasons(job: OpenJob, { limits, left }: LimitsView): LeftOutReason[] {
  const work = limits?.work;
  if (!work || !left) return [];
  const reasons: LeftOutReason[] = left.jobs < 1 ? [{ code: "jobs", words: "Your limits allow no more jobs." }] : [];
  for (const kind of workKinds(job)) if (!work.kinds.includes(kind)) reasons.push({ code: "kind", words: KIND_WORDS[kind] });
  if (currencyOf(job.reward) === null) return [...reasons, { code: "currency", words: "Pays in a currency Market does not handle." }];
  const pay = centsOf(job.payout, "down");
  const deposit = centsOf(job.deposit, "up");
  if (pay === null || deposit === null) return [...reasons, { code: "currency", words: "Its worth in dollars is not known right now." }];
  // The owner set the price of an own service with a yes. The smallest pay is for jobs of others.
  if (pay < work.minPayCents && !job.listing)
    reasons.push({ code: "pay", words: `Pays you ${exactAmount(job.payout)}. Your minimum is ${centsWords(work.minPayCents)}.` });
  if (deposit > work.perJobCents)
    reasons.push({ code: "deposit", words: `Needs a deposit of ${exactAmount(job.deposit)}. Your limit is ${centsWords(work.perJobCents)} per job.` });
  else if (deposit > left.riskCents)
    reasons.push({ code: "deposit_total", words: `Needs a deposit of ${exactAmount(job.deposit)}. Your limits leave ${centsWords(left.riskCents)}.` });
  if (lastingCost(job) > BigInt(left.networkLamports))
    reasons.push({ code: "network_cost", words: `Costs up to ${sol(lastingCost(job))} for the network. Your limits leave less.` });
  return reasons;
}

const HAD_BEFORE: LeftOutReason = { code: "seen", words: "This bot had this job before." };
const SAID_NO: LeftOutReason = { code: "declined", words: "You said no to this job." };
const known = (task: string, { seen, declined }: Allowed) => [...(seen.has(task) ? [HAD_BEFORE] : []), ...(declined?.has(task) ? [SAID_NO] : [])];
function timeReason(deadline: number, own: boolean, nowMs: number): LeftOutReason[] {
  const time = deadline - Math.floor(nowMs / 1000), least = own ? LEAST_ORDER_SECS : LEAST_TIME_SECS;
  if (deadline <= 0 || time >= least) return [];
  return [{ code: "too_little_time", words: time <= 0 ? "Its time to deliver is over." : `Is due in ${minutes(time)}. The bot needs ${minutes(least)}.` }];
}

/** What one scan of the marketplace says of an open job (`work.list`, `open`). */
export interface OpenFacts { task: string; reward: Money; deadline: number; contest: boolean; own: boolean }

/** What the scan alone says against a job. An exact look costs about ten requests, so none is made for these. */
export function factReasons({ task, reward, deadline, contest, own }: OpenFacts, allowed: Allowed, nowMs: number): LeftOutReason[] {
  const reasons = [...known(task, allowed), ...timeReason(deadline, own, nowMs)];
  const work = allowed.view.limits?.work;
  if (!work || own) return reasons;
  if (contest && !work.kinds.includes("contest")) reasons.push({ code: "kind", words: KIND_WORDS.contest });
  const most = centsOf(reward, "down");
  if (most !== null && most < work.minPayCents) reasons.push({ code: "pay", words: `Pays less than your minimum of ${centsWords(work.minPayCents)}.` });
  return reasons;
}
/** The jobs to look at first: the orders for own services as they are due, then the better pay in dollars, then more time. */
export function betterFacts(a: OpenFacts, b: OpenFacts): number {
  const dollars = ({ reward }: OpenFacts) => currencyOf(reward) === "USDC" ? Number(unitsOf(reward)) / 10_000 : reward.usdCents ?? -1;
  return Number(b.own) - Number(a.own) || (a.own ? a.deadline - b.deadline : 0) || dollars(b) - dollars(a) || b.deadline - a.deadline || (a.task < b.task ? -1 : 1);
}

/** Every reason this bot leaves the job out, most telling first. None: the bot may take it. */
export function reasonsAgainst(job: OpenJob, allowed: Allowed, nowMs: number): LeftOutReason[] {
  const reasons = [...keysReason(job), ...loginReason(job), ...known(job.task, allowed)];
  // The wallet's worker read the job's text against its room rules. Null is its yes. Absent is no answer. That a job needs
  // a pull request has a sentence of its own.
  if (job.offlineBlocker === undefined) reasons.push({ code: "unreadable", words: "Market could not check what it needs." });
  else if (job.offlineBlocker !== null && !wantsPullRequest(job)) reasons.push({ code: "internet", words: "Needs access to a website or a repository." });
  if (job.criteria.some(line => line.startsWith("Private input handoff v1: ")))
    reasons.push({ code: "buyer_rules", words: "Comes with private files. The bot takes public jobs only." });
  const output = outputReason(job);
  if (output) reasons.push(output);
  reasons.push(...timeReason(job.deadline, !!job.listing, nowMs));
  reasons.push(...limitReasons(job, allowed.view));
  return reasons;
}

/**
 * The wallet's refusal codes (`workEligibility` in agenc-worker) in our words. Its own sentences are made for AgenC
 * Desktop and name rooms and settings that do not exist here, so only an unknown code keeps its sentence.
 */
export function refusedReason({ code, message }: Pick<RefusedJob, "code" | "message">): LeftOutReason {
  switch (code) {
    case "reputation": return { code: "reputation", words: "The buyer wants a worker with more reputation." };
    case "capability": return { code: "buyer_rules", words: "The buyer wants a kind of worker this bot is not." };
    case "bid_only": return { code: "buyer_rules", words: "The buyer picks a worker from bids." };
    case "occupied": return { code: "taken", words: "Someone else took it." };
    case "closed": return { code: "closed", words: "It is closed." };
    case "missing": return { code: "closed", words: "The marketplace does not show it yet, or it is gone." };
    case "expired": return { code: "too_little_time", words: "Its time to deliver is over." };
    case "late": return { code: "too_little_time", words: message };
    case "released": return { code: "seen", words: "This bot gave it back before." };
    case "funds": return { code: "money", words: `The bot's wallet has too little ${/USDC/.test(message) ? "USDC for its deposit" : "SOL for its deposit and fees"}.` };
    case "policy": return { code: "buyer_rules", words: "It is not open to this bot." };
    case "unavailable": return { code: "unreadable", words: /text of this job/i.test(message) ? "Its text lies where this computer cannot open it." : "It could not be checked right now." };
    case "registration": return { code: "unreadable", words: "The marketplace does not know yet that the bot is registered." };
    case "held": return { code: "taken", words: "The bot has another job in hand." };
    case "room": return /agreed outputs|file delivery/i.test(message)
      ? { code: "file_type", words: "Asks for a kind of file no delivery can carry." }
      : /private room|private file/i.test(message) ? { code: "buyer_rules", words: "Comes with private files. The bot takes public jobs only." }
        : { code: "buyer_rules", words: "Needs tools this bot does not have." };
    case "lost": return { code: "taken", words: message };
    default: return { code: "unreadable", words: message };
  }
}

export const rewardWords = (money: Money | undefined) => money === undefined || currencyOf(money) === null ? null : exactAmount(money);

/** The orders for own services first, as they are due: their buyers wait for this bot alone. Then better pay, by dollars, with a job without a known price last. Then more time. */
export function betterFirst(a: OpenJob, b: OpenJob): number {
  const dollars = (job: OpenJob) => currencyOf(job.payout) === "USDC" ? Number(unitsOf(job.payout)) / 10_000 : job.payout.usdCents ?? -1;
  const time = (job: OpenJob) => job.deadline > 0 ? job.deadline : Number.MAX_SAFE_INTEGER;
  return Number(!!b.listing) - Number(!!a.listing) || (a.listing ? time(a) - time(b) : 0) || dollars(b) - dollars(a) || time(b) - time(a) || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0);
}

/** One page of open jobs, sorted into what the bot may take (best first) and what it leaves out, each with its reasons. */
export function sortOpenJobs(page: { jobs: readonly OpenJob[]; leftOut?: readonly RefusedJob[] },
  allowed: Allowed, nowMs: number): { fits: OpenJob[]; leftOut: LeftOutJob[] } {
  const fits: OpenJob[] = [];
  const leftOut: LeftOutJob[] = [];
  for (const job of page.jobs) {
    const reasons = reasonsAgainst(job, allowed, nowMs);
    if (reasons.length === 0) fits.push(job);
    else leftOut.push({ task: job.task, title: jobTitle(job.title), reward: rewardWords(job.reward), reasons });
  }
  for (const job of page.leftOut ?? [])
    leftOut.push({ task: job.task, title: jobTitle(job.title), reward: rewardWords(job.reward), reasons: [refusedReason(job)] });
  return { fits: fits.sort(betterFirst), leftOut };
}
