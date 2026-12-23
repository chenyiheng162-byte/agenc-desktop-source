/**
 * The desk: one private folder per job, the only place the bot works in.
 *
 *   jobs/<job>/JOB.md          what the buyer wants, written here once the claim is final
 *   jobs/<job>/out/            files the bot makes for the buyer
 *   jobs/<job>/in/             files that came with the job
 *   jobs/<job>/delivery.json   what the bot handed in, checked, with its files inside
 *
 * No key, socket, address book or setting is ever in it, and nothing here follows a link out of it. The background part
 * writes and reads it, and the room (room.ts) shows a command nothing else.
 */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deliveryFileProblem, MAX_DELIVERY_FILES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { shortId } from "../ids.js";
import { writeWhole } from "../store/lines.js";
import { OTHERS_WORDS, when } from "../words.js";
import { checkResult, sha256, type Asked, type CheckedResult, type HandedIn, type WorkResult } from "./result.js";

export interface DeskJob {
  task: string;
  /** 0 for the first delivery, then the number of times the buyer asked for changes. */
  round: number;
  title: string;
  /** The buyer's words. */
  text: string;
  /** The buyer's checks, without the line that lists agreed files. */
  checks: readonly string[];
  /** File names the delivery must hold. */
  files: readonly string[];
  /** What the buyer wants changed, in a later round. */
  note?: string | null;
  /** Unix seconds. */
  deliverBy: number | null;
}

const JOB_ID = /^job-[0-9a-f]{8}$/;
const MAX_HANDED_BYTES = 2 * 1024 * 1024;

export class Desk {
  constructor(/** The `jobs` folder. */ readonly jobs: string) {}

  folder(job: string): string {
    if (!JOB_ID.test(job)) throw new Error("Not a job of this bot.");
    return join(this.jobs, job);
  }

  /** Lay the job out for the bot. Its own files in `out` stay, so a later round goes on from them. */
  open(entry: DeskJob): string {
    const folder = this.folder(shortId("job", entry.task));
    for (const dir of [this.jobs, folder, join(folder, "in"), join(folder, "out")]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) throw new Error("The folder of this job is not a folder.");
    }
    const lines = [`# ${entry.title}`, "", OTHERS_WORDS, "",
      "Put files for the buyer into the out folder. Hand the job in with market_work, action deliver."];
    if (entry.files.length > 0) lines.push(`The buyer wants these files: ${entry.files.join(", ")}`);
    if (entry.deliverBy !== null) lines.push(`Be done by ${when(entry.deliverBy * 1000)}.`);
    if (entry.note != null) lines.push("", "## What the buyer wants changed", "", entry.note);
    lines.push("", "## What the buyer wants", "", entry.text);
    if (entry.checks.length > 0) lines.push("", "## What the buyer checks", "", ...entry.checks.map(line => `- ${line}`));
    writeWhole(join(folder, "JOB.md"), lines.join("\n") + "\n");
    return folder;
  }

  /** Whether the bot's text and files are what the job asks for, in plain words. Sends nothing. */
  check(job: string, handed: HandedIn, asked: Asked): CheckedResult {
    const folder = this.folder(job), out = join(folder, "out");
    // No part of the way to a file may be a link: the bot can put one there.
    const whole = [this.jobs, folder].every(dir => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory());
    if (!whole) return { result: null, problems: ["The folder of this job is not a folder any more. Ask for the job again with action read."], advice: [] };
    return checkResult(out, handed, asked);
  }

  /** Keep a checked result for sending. It holds the files themselves, so a later change in `out` changes nothing. */
  handIn(job: string, round: number, result: WorkResult): void {
    writeWhole(join(this.folder(job), "delivery.json"), JSON.stringify({ v: 1, round, text: result.text,
      files: result.files.map(file => ({ name: file.name, sha256: file.sha256, base64: file.bytes.toString("base64") })) }));
  }

  /** What was handed in for this round, whole and unchanged, or null. One of an earlier round never counts for a later. */
  handed(job: string, round: number): WorkResult | null {
    let fd: number;
    try { fd = openSync(join(this.folder(job), "delivery.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch { return null; }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_HANDED_BYTES) return null;
      const saved = JSON.parse(readFileSync(fd, "utf8")) as { v?: unknown; round?: unknown; text?: unknown; files?: unknown };
      if (saved.v !== 1 || saved.round !== round) return null;
      if (typeof saved.text !== "string" || !Array.isArray(saved.files) || saved.files.length > MAX_DELIVERY_FILES) return null;
      const files = saved.files.map((file: { name: string; sha256: string; base64: string }) => ({ name: file.name, sha256: file.sha256, bytes: Buffer.from(file.base64, "base64") }));
      if (files.some(file => sha256(file.bytes) !== file.sha256 || deliveryFileProblem(file.name, file.bytes) !== null)) return null;
      return { text: saved.text, files };
    } catch { return null; } finally { closeSync(fd); }
  }

  /** The delivery is on the marketplace, or the job is over: nothing of this round may be sent again. */
  clear(job: string): void { rmSync(join(this.folder(job), "delivery.json"), { force: true }); }

  /** Remove the folders of jobs that ended more than `days` ago. Only folders this desk made. */
  tidy(ended: ReadonlyMap<string, number>, nowMs: number, days = 14): void {
    let names: string[];
    try { names = readdirSync(this.jobs); } catch { return; }
    for (const name of names) {
      const at = ended.get(name);
      if (JOB_ID.test(name) && at !== undefined && nowMs - at > days * 86_400_000) rmSync(join(this.jobs, name), { recursive: true, force: true });
    }
  }
}
