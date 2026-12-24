/**
 * What a person wants done, made ready for a stranger who reads nothing but this text.
 *
 * Nothing here talks to the wallet or the network. The wallet checks every part again before it quotes. These checks
 * are here so that the bot hears about a problem while the person is still in the chat, and hears all of them at once.
 */
import { AGREED_OUTPUT_KINDS, agreedOutputProblem, deliveryFileType } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import type { Amount } from "../contract.js";
import { words as amountText } from "../money.js";
import { plain } from "../words.js";

/** The marketplace takes nothing below 1.00 USDC. In SOL a smaller reward does not cover what a worker sets aside for it. */
export const LEAST: Readonly<Record<Amount["asset"], bigint>> = { USDC: 1_000_000n, SOL: 10_000_000n };
/** The wallet's own limits for a brief and its checks. */
export const BRIEF_MAX = 4_000;
const CHECK_MAX = 300;
const CHECKS_MAX = 8;
/** The wallet shortens a longer title, so the person would see another one than they gave. */
export const TITLE_MAX = 60;
/** The marketplace gives whoever holds a contest two days after the time to deliver to choose, always. */
const CHOOSE_HOURS = 48;
/** As Desktop: a request without a time gives whoever takes it a week, and a day to look at the delivery. */
export const DEFAULT_DELIVER_HOURS = 7 * 24;
export const DEFAULT_REVIEW_HOURS = 24;
const HOUR = 3_600;

interface Terms {
  price: Amount;
  /** How long whoever does it has, counted from the moment the request is sent. */
  deliverSecs: number;
  reviewSecs: number;
  checks: string[];
  files: string[];
}
export interface PostWish extends Terms {
  kind: "post";
  title: string;
  /** Exactly what is published. */
  brief: string;
  /** A contest: so many can deliver, and one of them gets the price. */
  entries?: number;
}
export interface HireWish extends Terms {
  kind: "hire";
  title: string;
  brief: string;
  service: string;
  /** The service as it was when it was asked for. A later price or description needs a new look at the quote. */
  specHash: string;
}
export type Wish = PostWish | HireWish;

export type Checked<W extends Wish> =
  | { ok: true; wish: W; notes: string[] }
  | { ok: false; problems: string[]; missing?: string[] };

export interface TermsInput {
  review_hours?: number | undefined;
  checks?: string[] | undefined;
  files?: string[] | undefined;
}
export interface PostInput extends TermsInput {
  title?: string | undefined;
  request?: string | undefined;
  deliver?: string | undefined;
  reward_usdc?: string | number | undefined;
  reward_sol?: string | number | undefined;
  entries?: number | undefined;
  days?: number | undefined;
  deliver_hours?: number | undefined;
}
export interface HireInput extends TermsInput {
  request?: string | undefined;
  fields?: Record<string, string> | undefined;
  max_usdc?: string | number | undefined;
  max_sol?: string | number | undefined;
}

/** Text as it will be published: the marketplace folds it (NFKC), so the person must see it folded too. */
export function published(raw: string): string {
  return plain(raw, 20_000).normalize("NFKC").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** Raised and lowered figures, fractions, numbers in circles: published, they read as other numbers. */
const FOLDED = new RegExp("[\\u00b2\\u00b3\\u00b9\\u00bc-\\u00be\\u2070-\\u209f\\u2150-\\u215f\\u2460-\\u249b]");
const oneLine = (raw: string): string => published(raw).replace(/\s+/g, " ");
const words = (text: string): number => text.match(/\p{L}[\p{L}\p{M}'’-]*/gu)?.length ?? 0;

/** "5", "2.50", 5: an exact amount in base units. Null for anything that is not plainly one. */
export function parseAmount(value: string | number, asset: Amount["asset"]): Amount | null {
  const places = asset === "USDC" ? 6 : 9;
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d+))?$/.exec(String(value).trim());
  const fraction = match?.[2] ?? "";
  if (!match || fraction.length > places) return null;
  return { asset, units: BigInt(match[1]! + fraction.padEnd(places, "0")).toString() };
}

function amountOf(usdc: string | number | undefined, sol: string | number | undefined, what: string, problems: string[]): Amount | null {
  if ((usdc === undefined) === (sol === undefined)) {
    problems.push(usdc === undefined ? `Say ${what}, in USDC or in SOL.` : `Say ${what} in one currency only.`);
    return null;
  }
  const amount = usdc !== undefined ? parseAmount(usdc, "USDC") : parseAmount(sol!, "SOL");
  if (!amount) problems.push("Write the amount as a plain number, for example 5 or 2.50.");
  return amount;
}

function hours(value: number | undefined, least: number, most: number, what: string, problems: string[]): number | null {
  if (value === undefined) return null;
  if (!Number.isFinite(value) || value < least || value > most) {
    problems.push(`${what} must be from ${least} to ${most} hours.`);
    return null;
  }
  return Math.round(value * HOUR);
}

/** The parts a post and a hire share. */
function terms(input: TermsInput, problems: string[], notes: string[]) {
  const checks = (input.checks ?? []).map(oneLine).filter(line => line !== "");
  if (checks.length > CHECKS_MAX) problems.push(`Use at most ${CHECKS_MAX} checks.`);
  if (checks.some(line => line.length > CHECK_MAX)) problems.push(`Keep each check to ${CHECK_MAX} characters.`);
  const files = (input.files ?? []).map(name => name.trim()).filter(name => name !== "");
  if (files.length > 8) problems.push("Ask for at most 8 files.");
  if (new Set(files.map(name => name.toLowerCase())).size !== files.length) problems.push("Give each file a name of its own.");
  const refused = files.filter(name => agreedOutputProblem(name) !== null);
  // Said with the kinds that work: whoever delivers another kind could never be paid from here.
  if (refused.length > 0)
    problems.push(`${refused.map(name => `"${name.slice(0, 64)}"`).join(", ")} cannot be a required file. These kinds work: ${AGREED_OUTPUT_KINDS}.`);
  else if (files.some(name => !deliveryFileType(name)?.startsWith("text/") && !name.toLowerCase().endsWith(".json")))
    notes.push("Few workers can hand in pictures, PDF or ZIP files. If text is enough, leave the file out.");
  const reviewSecs = hours(input.review_hours, 1, 168, "The time to look at the delivery", problems) ?? DEFAULT_REVIEW_HOURS * HOUR;
  if (reviewSecs < 12 * HOUR)
    notes.push(`There are only ${reviewSecs / HOUR} hours to look at the delivery. After that it is paid by itself.`);
  return { checks, files, reviewSecs };
}

/** What only a person in this chat could understand. A hint for the bot, never a refusal: the text may be about such things. */
function hints(brief: string, raw: string, notes: string[]): void {
  if (/(?:^|[\s"'(<])(?:~\/|\/home\/|file:\/\/)\S/i.test(brief))
    notes.push("The text names a file on a computer. Others cannot open it. Put what they need into the text.");
  if (/\b(?:attached|attachment|see above|as discussed|this chat|our chat)\b/i.test(brief))
    notes.push("The text points to something others do not see. They read only this text.");
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(brief)) notes.push("The text has an email address. Anyone can read it.");
  if (FOLDED.test(raw)) notes.push("Some signs are published in plain form, for example ² as 2 and ½ as 1/2. Read the text once more.");
}

/** The wallet's title of a brief without one: its first sentence. */
export function titleOf(brief: string): string {
  const line = brief.split("\n").find(entry => entry.trim() !== "") ?? "";
  const end = /[.!?](?=\s|$)/.exec(line);
  const title = line.slice(0, end ? end.index : line.length).replace(/[\s.!?,;:]+$/, "");
  return title.length <= TITLE_MAX ? title || "Request" : `${title.slice(0, TITLE_MAX - 3).trimEnd()}...`;
}

export function checkPost(input: PostInput): Checked<PostWish> {
  const problems: string[] = [], notes: string[] = [];
  const title = oneLine(input.title ?? "").replace(/[\s.!?,;:]+$/, "");
  if (title !== "") {
    if (title.length > TITLE_MAX) problems.push(`Keep the title to ${TITLE_MAX} characters.`);
    if (/[.!?]\s/.test(title)) problems.push("Make the title one short line without a full stop inside.");
    if (words(title) === 0) problems.push("Write the title in words.");
  }
  const text = published(input.request ?? "");
  const deliver = published(input.deliver ?? "");
  if (words(text) < 3) problems.push("Say in a few sentences what is wanted. Whoever takes the job reads only this text.");
  const brief = [title, text, deliver && `What to deliver: ${deliver}`].filter(Boolean).join("\n\n");
  if (brief.length > BRIEF_MAX) problems.push(`Shorten the text to ${BRIEF_MAX.toLocaleString("en-US")} characters. It has ${brief.length.toLocaleString("en-US")}.`);
  const price = amountOf(input.reward_usdc, input.reward_sol, "what the job pays", problems);
  if (price && BigInt(price.units) < LEAST[price.asset])
    problems.push(`The least a job can pay is ${amountText({ asset: price.asset, units: LEAST[price.asset].toString() })}.`);
  if (input.days !== undefined && input.deliver_hours !== undefined) problems.push("Give the time to deliver in days or in hours, not both.");
  const deliverSecs = hours(input.deliver_hours ?? (input.days === undefined ? undefined : input.days * 24), 1, 720, "The time to deliver", problems)
    ?? DEFAULT_DELIVER_HOURS * HOUR;
  if (input.days === undefined && input.deliver_hours === undefined) notes.push("No time to deliver was given, so whoever takes it has 7 days.");
  if (deliver === "" && (input.files ?? []).length === 0) notes.push("The text does not say apart what to hand in. Workers do better when it does.");
  const { entries } = input;
  if (entries && price?.asset === "USDC") problems.push("The prize of a contest is paid in SOL. Ask the person how much SOL, and give reward_sol.");
  // Without the file it was asked for, a delivery could neither win nor get its share.
  if (entries && input.files?.some(name => name.trim())) problems.push("A contest cannot ask for files by name. Say in request what to hand in.");
  const rest = terms(entries ? { checks: input.checks, review_hours: CHOOSE_HOURS } : input, problems, notes);
  hints(brief, [input.title, input.request, input.deliver].join(" "), notes);
  if (problems.length > 0 || !price) return { ok: false, problems };
  return { ok: true, notes, wish: { kind: "post", title: title || titleOf(brief), brief, price, deliverSecs, ...rest, ...(entries && { entries }) } };
}

const key = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * What a hire asks for, in the words of the call alone. The price and the description of the service are no part of it:
 * its provider can change them, or take the service off the marketplace, while it works on the order.
 */
export const hireWords = (input: HireInput & { service?: string | undefined }): string => JSON.stringify([input.service, published(input.request ?? ""),
  Object.entries(input.fields ?? {}).map(([name, value]) => [key(name), published(String(value))]).filter(([, value]) => value !== "").sort(([a], [b]) => (a! < b! ? -1 : 1)),
  input.review_hours ?? DEFAULT_REVIEW_HOURS, (input.checks ?? []).map(oneLine).filter(Boolean), (input.files ?? []).map(name => name.trim()).filter(Boolean)]);
/** Whether an order at this price is within the most this call allows. */
export function allows(input: HireInput, price: Amount): boolean {
  if (input.max_usdc === undefined && input.max_sol === undefined) return true;
  const problems: string[] = [], most = amountOf(input.max_usdc, input.max_sol, "the most you pay", problems);
  return problems.length === 0 && !(most?.asset === price.asset && BigInt(price.units) > BigInt(most.units));
}

/** The price of a service as the marketplace holds it. Null for a currency that cannot be paid from here. */
export function servicePrice(service: Pick<ServiceView, "price">): Amount | null {
  const { mint, decimals, units, lamports } = service.price;
  if (mint == null) return { asset: "SOL", units: lamports };
  return mint === USDC_MINT && decimals === 6 ? { asset: "USDC", units: units ?? lamports } : null;
}

export function checkHire(input: HireInput, service: ServiceView & { supplier?: unknown }): Checked<HireWish> {
  const problems: string[] = [], notes: string[] = [];
  const price = servicePrice(service);
  if (!price) problems.push("This service is priced in a currency that cannot be paid from here.");
  if (service.state !== undefined && service.state !== "active") problems.push("This service is not on offer now.");
  if (service.details !== "ready" || !service.specHashHex) problems.push("The description of this service could not be read. Try again later.");
  if (service.deliverySecs === null) problems.push("The provider set no time to deliver, so this service cannot be hired.");
  if (service.supplier) problems.push("This service passes work on to another provider. It can be hired in the AgenC app only.");
  if (price && (input.max_usdc !== undefined || input.max_sol !== undefined)) {
    const most = amountOf(input.max_usdc, input.max_sol, "the most you pay", problems);
    const cents = service.price.usdCents;
    // The list names a price in SOL in dollars too, and a USDC reads like a dollar. So a limit in dollars can be kept.
    if (most?.asset === "USDC" && price.asset === "SOL" && cents !== null) {
      if (Math.ceil(cents) * 10_000 > Number(most.units)) problems.push(`This service costs ${amountText(price)}, about ${(Math.ceil(cents) / 100).toFixed(2)} USDC now. That is above the ${amountText(most)} you allowed.`);
      else notes.push(`This service is paid in SOL: ${amountText(price)}, about ${(Math.ceil(cents) / 100).toFixed(2)} USDC now.`);
    } else if (most && most.asset !== price.asset) problems.push(`This service costs ${amountText(price)}. Give the most you pay as max_${price.asset.toLowerCase()}.`);
    else if (most && BigInt(price.units) > BigInt(most.units)) problems.push(`This service costs ${amountText(price)}. That is above the ${amountText(most)} you allowed.`);
  }
  // A provider names what it needs. Each of them is a field, and an empty one costs a round of changes later.
  const given = new Map(Object.entries(input.fields ?? {}).map(([name, value]) => [key(name), published(String(value))]));
  const missing = service.inputs.filter(name => !given.get(key(name)));
  if (missing.length > 0) problems.push(missing.length === 1
    ? "The provider asks for one more thing. Its name is in data. Ask the person, then send it in fields."
    : `The provider asks for ${missing.length} more things. Their names are in data. Ask the person, then send them in fields.`);
  const text = published(input.request ?? "");
  if (words(text) === 0 && service.inputs.length === 0) problems.push("Say what you want from this service.");
  const known = new Set(service.inputs.map(key));
  const lines = [...service.inputs.map(name => [oneLine(name), given.get(key(name)) ?? ""]),
    ...Object.entries(input.fields ?? {}).filter(([name]) => !known.has(key(name))).map(([name, value]) => [oneLine(name), published(String(value))])]
    .filter(([, value]) => value !== "").map(([name, value]) => `${name}: ${value}`);
  const brief = [text, lines.join("\n")].filter(Boolean).join("\n\n");
  if (brief.length > BRIEF_MAX) problems.push(`Shorten the text to ${BRIEF_MAX.toLocaleString("en-US")} characters. It has ${brief.length.toLocaleString("en-US")}.`);
  const rest = terms(input, problems, notes);
  hints(brief, [input.request, ...Object.values(input.fields ?? {})].join(" "), notes);
  if (problems.length > 0 || !price) return { ok: false, problems, ...(missing.length > 0 && { missing }) };
  return { ok: true, notes, wish: { kind: "hire", title: oneLine(service.name).slice(0, 120), brief, price, service: service.listing,
    specHash: service.specHashHex!, deliverSecs: service.deliverySecs!, ...rest } };
}
