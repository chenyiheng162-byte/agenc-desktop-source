/**
 * What the bot hands in for a job, read once and checked against what the job asks for.
 *
 * The job's folder is written by a program that read a stranger's text, so it is read the way a delivery from a job room
 * is: only plain files of a kind a delivery carries, by name, size and content, never through a link. What passes is
 * held in memory with its fingerprints. The folder can change afterwards; what is sent cannot.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { deliveryFileProblem, deliveryFileType, MAX_DELIVERY_FILE_BYTES, MAX_DELIVERY_FILES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { holdsKey, KEY_INSIDE, type BotKeys } from "../secrets.js";
import { agreedOutputs, botWrites, BOT_FILE_KINDS } from "./rules.js";

/** The text of a delivery, in UTF-8 bytes. The wallet's own limit for a text the owner writes (`MAX_OWN_DELIVERY_BYTES`). */
export const MAX_TEXT_BYTES = 100_000;
/** All files of one delivery together, so that they fit one message between the bot's programs. */
export const MAX_FILES_BYTES = 512 * 1024;

export interface ResultFile { name: string; bytes: Buffer; sha256: string }
export interface WorkResult { text: string; files: ResultFile[] }
export interface CheckedResult {
  /** Null while anything is missing or wrong. */
  result: WorkResult | null;
  /** What the bot has to put right, one plain sentence each. */
  problems: string[];
  /** Worth a look, but no reason not to send. */
  advice: string[];
}
/** What the bot says it hands in: its text, and the names of files in the job's `out` folder. */
export interface HandedIn { text?: string; files?: readonly string[] }
export interface Asked { checks: readonly string[]; /** The job wants a pull request, so its text must name one. */ pullRequest?: boolean; /** What neither the text nor a file may hold (`keysHere`). */ keys?: BotKeys }

const NO_KEYS: BotKeys = { addresses: [], secrets: [], texts: [] };
const kilobytes = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** One plain file, whole, or why not. Opened without following a link and without waiting on a pipe. */
function readPlain(path: string, limit: number): Buffer | "not-a-file" | "too-large" {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (missing(error)) throw error; return "not-a-file"; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return "not-a-file";
    if (stat.size > limit) return "too-large";
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    for (let read = -1; read !== 0 && size < bytes.length; size += read) read = readSync(fd, bytes, size, bytes.length - size, null);
    return size > limit ? "too-large" : Buffer.from(bytes.subarray(0, size));
  } finally { closeSync(fd); }
}

/** Text a person can read: UTF-8 without control characters other than tabs and line ends. */
function readable(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? null : text;
  } catch { return null; }
}

/** The rows of a CSV file by RFC 4180, or null when a quote is left open. */
function csvWidths(text: string): number[] | null {
  const widths: number[] = [];
  let width = 1, quoted = false, empty = true;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') { if (text[i + 1] === '"') i++; else quoted = false; }
      continue;
    }
    if (char === '"' && (i === 0 || /[,\n\r]/.test(text[i - 1]!))) { quoted = true; empty = false; }
    else if (char === ",") { width++; empty = false; }
    else if (char === "\n") { if (!empty) widths.push(width); width = 1; empty = true; }
    else if (char !== "\r") empty = false;
  }
  if (quoted) return null;
  if (!empty) widths.push(width);
  return widths;
}

function contentProblem(name: string, bytes: Buffer, advice: string[]): string | null {
  const text = readable(bytes);
  if (text === null) return `${name} is not readable text. Save it as plain UTF-8 text.`;
  if (!text.trim()) return `${name} is empty.`;
  if (/\.json$/i.test(name)) {
    try { JSON.parse(text.replace(/^﻿/, "")); } catch { return `${name} is not valid JSON.`; }
  }
  if (/\.csv$/i.test(name)) {
    const widths = csvWidths(text);
    if (widths === null) return `${name} has a quote that is never closed.`;
    const odd = widths.findIndex(width => width !== widths[0]);
    if (odd > 0) advice.push(`Row ${odd + 1} of ${name} has ${widths[odd]} ${widths[odd] === 1 ? "column" : "columns"} and the first row has ${widths[0]}.`);
  }
  return null;
}

/** The names in the job's `out` folder, or why there are none. Hidden files and editor backups are nobody's delivery. */
function outNames(dir: string): string[] | "not-a-folder" {
  try {
    if (!lstatSync(dir).isDirectory()) return "not-a-folder";
    return readdirSync(dir).filter(name => !name.startsWith(".") && !name.endsWith("~")).sort();
  } catch (error) { if (missing(error)) return []; throw error; }
}

function readFile(dir: string, name: string, keys: BotKeys, problems: string[], advice: string[]): ResultFile | null {
  // A name can hold anything. Only one a delivery could carry is said back.
  if (deliveryFileType(name) === null || !botWrites(name)) {
    problems.push(`${/^[\w.-]{1,64}$/.test(name) ? name : "A file with an unusual name"} cannot be handed in. Use a simple name that ends in ${BOT_FILE_KINDS.join(", ")}.`);
    return null;
  }
  let bytes: ReturnType<typeof readPlain>;
  try { bytes = readPlain(join(dir, name), MAX_DELIVERY_FILE_BYTES); }
  catch (error) {
    if (!missing(error)) throw error;
    problems.push(`${name} is not in the out folder.`);
    return null;
  }
  if (bytes === "not-a-file") problems.push(`${name} is a link or a folder. Put the file itself into the out folder.`);
  else if (bytes === "too-large") problems.push(`${name} is larger than ${kilobytes(MAX_DELIVERY_FILE_BYTES)}. Make it smaller.`);
  else {
    const problem = bytes.length === 0 ? `${name} is empty.` : holdsKey(bytes, keys) ? `${KEY_INSIDE} It is in ${name}.` : deliveryFileProblem(name, bytes) !== null
      ? `${name} is not readable text. Save it as plain UTF-8 text.` : contentProblem(name, bytes, advice);
    if (problem === null) return { name, bytes, sha256: sha256(bytes) };
    problems.push(problem);
  }
  return null;
}

export interface AnswerLimit { sentence: boolean; words: number | null }

/** Accept only a plain direction for the whole answer. A repeated check can confirm the same limit. */
export function answerLimit(request: string, checks: readonly string[]): AnswerLimit | null {
  let words: number | null = null, sentence = false;
  const lines = [request, ...checks].flatMap(line => line.split(/(?:[.!?]\s+|\n+)/));
  for (const line of lines) {
    const body = line.trim().replace(/\s+/g, " ").replace(/[.!]$/, "")
      .replace(/^(?:(?:write|use|give|send|submit|return|provide) )?(?:(?:only|exactly|just) )?/i, "");
    const one = /^one (?:english )?sentence(?: (?:of|in|with)|,)?(?: |$)/i;
    const single = one.test(body);
    const rest = single ? body.replace(one, "") : body.replace(/^(?:an? |the |your )?(?:answer|response|reply) (?:in|of) /i, "");
    const match = /^(?:(?:up to|at most|no more than) ([1-9]\d{0,2}) words?|([1-9]\d{0,2}) words? or fewer)(?:$| (?:saying|reminding|explaining|about)\b)/i.exec(rest);
    if (!match && !(single && (!rest || /^(?:saying|reminding|explaining|about)\b/i.test(rest)))) continue;
    if (/\b(?:each|per|for every|or|instead|optionally)\b/i.test(rest.slice(match?.[0].length ?? 0))) continue;
    if (match) {
      const n = Number(match[1] ?? match[2]);
      if (words !== null && words !== n) return null;
      words = n;
    }
    sentence ||= single;
  }
  return sentence || words !== null ? { sentence, words } : null;
}

/** A reminder only. Nothing here changes the required delivery checks. */
export function lengthReminder(text: string, limit: AnswerLimit | null): string | null {
  if (!limit) return null;
  const label = (n: number) => n === 1 ? "1 word" : n + " words";
  if (limit.words !== null) {
    const count = text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
    if (count > limit.words) return "The brief asks for at most " + label(limit.words) + ". You wrote " + label(count) + ".";
  }
  if (limit.sentence) {
    let count = 0;
    for (const part of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text))
      if (/[\p{L}\p{N}]/u.test(part.segment)) count++;
    if (count !== 1) return "The brief asks for one sentence. You wrote " + count + " sentences.";
  }
  return null;
}

/**
 * Read what the bot hands in and say in plain words what is still missing. Reads only; changes and sends nothing.
 * Files the job names come along by themselves. Any other file goes only when the bot names it, so that notes and
 * half-done work in the folder never reach a buyer.
 */
export function checkResult(out: string, { text = "", files }: HandedIn, { checks, pullRequest, keys = NO_KEYS }: Asked): CheckedResult {
  const problems: string[] = [];
  const advice: string[] = [];
  const outputs = agreedOutputs(checks);
  if (outputs === null) return { result: null, problems: ["What this job wants handed in cannot be read. Give the job back."], advice };
  const present = outNames(out);
  if (present === "not-a-folder") return { result: null, problems: ["The out folder of this job is not a folder. Make it again."], advice };

  const wanted = new Set(files ?? []);
  for (const name of outputs.requiredFiles) {
    if (present.includes(name)) wanted.add(name);
    else {
      const near = present.find(entry => entry.toLowerCase() === name.toLowerCase());
      problems.push(near ? `The job asks for ${name}. Rename ${near} to exactly that.` : `The job asks for ${name}. Put it into the out folder.`);
      wanted.delete(name);
    }
  }
  const read: ResultFile[] = [];
  if (wanted.size > MAX_DELIVERY_FILES) problems.push(`These are ${wanted.size} files. A delivery holds at most ${MAX_DELIVERY_FILES}.`);
  else for (const name of [...wanted].sort()) {
    const file = readFile(out, name, keys, problems, advice);
    if (file) read.push(file);
  }
  if (new Set(read.map(file => file.name.toLowerCase())).size !== read.length)
    problems.push("Two files have the same name apart from capital letters. Rename one.");
  const total = read.reduce((sum, file) => sum + file.bytes.length, 0);
  if (total > MAX_FILES_BYTES) problems.push(`The files are ${kilobytes(total)} together. The most is ${kilobytes(MAX_FILES_BYTES)}.`);
  if (!outputs.allowTextOnly && outputs.requiredFiles.length === 0 && wanted.size === 0)
    problems.push(present.length > 0 ? `The job asks for at least one file. Name it in files. In the out folder: ${present.filter(botWrites).slice(0, 8).join(", ") || "none that can be handed in"}.`
      : "The job asks for at least one file. Put it into the out folder and name it in files.");

  const body = Buffer.from(text);
  if (holdsKey(text, keys)) problems.push(KEY_INSIDE);
  if (body.length > MAX_TEXT_BYTES) problems.push(`The text is longer than ${MAX_TEXT_BYTES.toLocaleString("en-US")} bytes. Make it shorter, or hand the long part in as a file.`);
  else if (body.toString() !== text || readable(body) === null) problems.push("The text has characters nobody can read. Send plain text.");
  // The wallet writes the list of files itself. A second one would read as part of the delivery's own.
  if (/(?:^|\n)---\nFiles with this delivery:(?:\n|$)/.test(text)) problems.push("Leave the list of files out of the text. It is added by itself.");
  if (pullRequest && !/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*/i.test(text))
    problems.push("The job needs a pull request. Put its full https://github.com address into the text.");
  let words = text;
  // Only a job that takes files alone needs no words of the bot's own.
  if (!text.trim() && problems.length === 0) {
    if (read.length === 0 || outputs.allowTextOnly) problems.push("The text is missing. Send the answer as text.");
    else words = read.length === 1 ? `The file you asked for: ${read[0]!.name}` : `The files you asked for: ${read.map(file => file.name).join(", ")}`;
  }
  return { result: problems.length > 0 ? null : { text: words, files: read }, problems, advice };
}
