/**
 * Code for the work of a stranger, run for the chat in its closed room (room.ts), one command at a time for each job and for
 * each delivery (rooms.ts).
 *
 * A call waits until the command ends, but no longer than a chat does. Then the command goes on, and the next call waits
 * for it again. What it prints is kept whole in a file that the next command can read. An answer has the beginning and the
 * end of it, as the words of a stranger. The room ends with this program, so one that was started again knows of no command.
 */
import { closeSync, ftruncateSync, openSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { BotFailure, type BotContext, type ToolAnswer, type ToolCall } from "../contract.js";
import { writeAll } from "../store/lines.js";
import { NOT_OUTSIDE, others, quoted } from "../words.js";
import { isFolder } from "./desk.js";
import { CUT_SHORT, PRINTED, runInRoom, standsIn, type Place, type RoomEnd } from "./room.js";

/** What an answer has of a long output, in bytes: its beginning and its end. Of a command that goes on, the end of what is there. */
const FIRST = 4_000, LAST = 8_000, SO_FAR = 1_500;
/** Nobody reads more than this. Whoever prints without end fills the disk and holds up everything else in this program. */
export const MOST = 32 * 1024 * 1024;
/** The names of sites that the room does not reach, at the end of its sentence (packages.ts). The program chose them. The open computer reaches them, so the way back is named behind it. */
const OTHER_SITES = /(?<= This one asked for ).+(?=\.$)/;
/** A shell did not find a program, such as pip. */
const NOT_FOUND = 127;
/** In place of a command: it ends the one that goes on, such as a server that never ends by itself. */
const STOP = "stop";
/** While a command goes on the room has its files, and they come back when they are looked through (room.ts). */
const NOT_YET = "Its files are closed until it has ended, then they are back.";
/** Where the next command finds everything that the last one printed. */
const WHOLE = "last-output.txt";

export interface Command {
  /** The short name of the job or the delivery. */
  job: string;
  /** Its folder on this computer, with `work` in it, and what of that a command sees. */
  folder: string;
  place: Place;
  /** For `/bin/sh -c`. Without one the call waits for the command that goes on, or hears how it ended. */
  line: string | undefined;
  packages: boolean;
  /** Somebody else did the work, and the bot only looks at it. */
  delivery?: true;
}

/** What a command prints: whole in a file that the room does not show it, and both ends of it here. */
class Printed {
  bytes = 0;
  #first = Buffer.alloc(0);
  #last = Buffer.alloc(0);
  readonly #file: string;
  #fd: number | null;

  constructor(folder: string) {
    this.#file = join(folder, PRINTED);
    rmSync(this.#file, { force: true });
    this.#fd = openSync(this.#file, "wx", 0o600);
  }

  add(part: Buffer): void {
    this.bytes += part.length;
    this.#first = Buffer.concat([this.#first, part.subarray(0, FIRST + LAST - this.#first.length)]);
    this.#last = Buffer.concat([this.#last, part.subarray(-LAST)]).subarray(-LAST);
    // On a full disk the answers still have both ends.
    if (this.#fd !== null) try { writeAll(this.#fd, part); } catch { closeSync(this.#fd); this.#fd = null; }
  }

  /** The last part was a sentence of the room's own (`RoomEnd.advice`). Ours stand in the text of an answer, so it is none of the program's words. */
  without(sentence: string): void {
    const at = this.#last.lastIndexOf(`\n${sentence}\n`);
    if (at < 0) return;
    this.bytes -= this.#last.length - at;
    this.#last = this.#last.subarray(0, at);
    this.#first = this.#first.subarray(0, this.bytes);
  }

  /** Puts the whole of it among the files of the work. A file or a link in that place goes, a folder moves aside, because it can be too large to look through here. False: it is not there. */
  keep(folder: string): boolean {
    const place = join(folder, "work", WHOLE);
    try {
      if (isFolder(place)) renameSync(place, `${place}.${Date.now()}`);
      if (this.#fd === null) { rmSync(this.#file); rmSync(place, { force: true }); return false; }
      ftruncateSync(this.#fd, this.bytes);
      closeSync(this.#fd);
      renameSync(this.#file, place);
      return true;
    } catch { return false; }
  }

  /** Nothing was run. */
  drop(): false { if (this.#fd !== null) closeSync(this.#fd); rmSync(this.#file, { force: true }); return false; }

  get long(): boolean { return this.bytes > FIRST + LAST; }
  /** Between the two ends of a long one. */
  get leftOut(): number { return this.bytes - FIRST - this.#last.length; }
  get first(): string { return text(this.long ? this.#first.subarray(0, FIRST) : this.#first); }
  last(bytes = LAST): string { return text(this.#last.subarray(-bytes)); }
}
/** Never half of a character, at neither end. */
function text(bytes: Buffer): string {
  const at = bytes.findIndex(byte => (byte & 0xc0) !== 0x80);
  return new StringDecoder("utf8").write(bytes.subarray(Math.max(0, at)));
}

/** `unseen`: it ran, and what it left could not be looked through for links that lead out of the room. */
type End = Omit<RoomEnd, "why"> & { why: RoomEnd["why"] | "unseen"; whole: boolean };
interface Run {
  readonly begun: number;
  readonly delivery?: true | undefined;
  readonly printed: Printed;
  readonly stop: AbortController;
  /** Settles when the command and everything it started are gone. */
  over: Promise<void>;
  end?: End;
  /** Why it was stopped from here. */
  why?: string;
}

const many = (count: number, one: string) => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;
const seconds = (run: Run) => many(Math.round((performance.now() - run.begun) / 1000), "second");

export class Runs {
  /** The last command of each job and delivery. */
  readonly #last = new Map<string, Run>();

  /** Starts this command, or waits for the one that goes on. The answer is there before `until`. */
  async run({ signal: life, log }: Pick<BotContext, "signal" | "log">, command: Command, { signal }: Pick<ToolCall, "signal">, until: number): Promise<ToolAnswer> {
    const { job, line } = command;
    if (line?.trim() === STOP) await this.stop(job, "you asked for it");
    let run = this.#last.get(job);
    if (line !== undefined && line.trim() !== STOP) {
      // Some models send several commands at once. They run one after the other.
      for (; run && !run.end; run = this.#last.get(job)) {
        await ended(run, until, signal);
        if (!run.end) throw new BotFailure("busy", `Nothing was run. Another command goes on for ${job}, and only one runs at a time. Wait for it: call market_work with action run and job ${job}, without a command. Then send this one again. ${NOT_YET} The command ${STOP} ends it now.`, "now", { job });
      }
      const program = standsIn(command.place);
      if (program !== undefined) throw new BotFailure("busy", `Nothing was run. Process ${program} on this computer stands in the folder of ${job} and would see files there before AgenC has looked through them. When it is your own shell, go somewhere else with cd ~ and send this one again. Another program has to leave or end first.`, "now", { job });
      this.#last.set(job, run = start(command, life, log));
    }
    if (!run) throw new BotFailure("gone", `AgenC knows of no command for ${job}. When it starts again it stops the one that goes on and forgets it. The files in /job/work and /job/out are still there. Send the command again.`, "now", { job });
    await ended(run, until, signal);
    if (run.end?.why === "busy") this.#last.delete(job);
    return run.end ? told(job, run, run.end) : {
      ok: true, text: `The command still runs, ${seconds(run)} by now.${run.printed.bytes ? " data.output_end is the last that it printed." : " It has printed nothing yet."} Wait for it: call market_work with action run and job ${job} again now, without a command. ${NOT_YET} After ten minutes it is stopped. The command ${STOP} ends it now.`,
      data: { state: "running", job, ...(run.printed.bytes && others({ output_end: run.printed.last(SO_FAR) })) },
    };
  }

  /** Stops what goes on for this job, and answers once it is gone. `why` ends the sentence that says so. True: something was stopped. */
  async stop(job: string, why: string): Promise<boolean> {
    const run = this.#last.get(job);
    if (!run || run.end) return false;
    run.why = why;
    run.stop.abort();
    await run.over;
    return true;
  }
}

function start({ folder, place, line, packages, delivery }: Command, life: AbortSignal, log: BotContext["log"]): Run {
  const run: Run = { begun: performance.now(), delivery, printed: new Printed(folder), stop: new AbortController(), over: Promise.resolve() };
  run.over = runInRoom(place, ["/bin/sh", "-c", line!], { packages, signal: AbortSignal.any([life, run.stop.signal]), onOutput(part) {
    if (run.printed.bytes > MOST) return;
    run.printed.add(part);
    if (run.printed.bytes <= MOST) return;
    run.why = `it printed more than ${MOST / 1024 / 1024} MB`;
    run.stop.abort();
  } }).catch((error: Error) => { log(`what a command left in the closed room: ${error.message}`); return { code: 1, why: "unseen" as const, gone: 0 }; }).then((end: Omit<End, "whole">) => {
    if (end.why === "no-room") log(`the closed room did not open: ${run.printed.first.slice(0, 300).trim()}`);
    if (end.advice) run.printed.without(end.advice);
    run.end = { ...end, whole: end.why === "busy" ? run.printed.drop() : run.printed.keep(folder) };
  });
  return run;
}

/** Waits until the command has ended or the call has no more time. */
function ended(run: Run, until: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, Math.max(0, until - performance.now()));
    signal.addEventListener("abort", done, { once: true });
    void run.over.then(done);
  });
}

/** The open computer has more time, more sites and more rights. So each end that could send a bot there names the way that is left. */
function wayOn({ why, code, advice }: End, delivery?: true): string | false {
  if (why in CUT_SHORT) return `Do it in smaller steps, /job/work stays as it is. ${delivery ? "Do not run it anywhere else." : "What cannot be done that way is not done in your own shell either: give the job back with action give_back."}`;
  if (code === NOT_FOUND) return "A program that is missing there is not installed on this computer. With packages true a command can bring it into the room, pip for example with: curl -sS https://bootstrap.pypa.io/get-pip.py | python3";
  if (advice) return !delivery && OTHER_SITES.test(advice) && NOT_OUTSIDE;
  return why === "ended" && code !== 0 && "What does not work there is not done in your own shell either.";
}

/** How a command ended, and what it printed. */
function told(job: string, { printed, delivery, why }: Run, end: End): ToolAnswer {
  if (end.why === "no-room") throw new BotFailure("failed", "The closed room does not open on this computer, so nothing was run. Do not run it anywhere else. " +
    (delivery ? "Look at the files without running them, and tell the person that they were not tried." : "Do the work without running code, or give the job back with action give_back."), "never", { job });
  // Not one of ours: those wait for each other above.
  if (end.why === "busy") throw new BotFailure("busy", `Nothing was run. A command that somebody typed on this computer goes on for ${job}, and only one runs at a time. Send this one again when it has ended.`, "later", { job });
  const how = {
    ...CUT_SHORT, time: "The command was stopped after ten minutes, the most it may take.",
    ended: `The command ended with exit code ${end.code}.`,
    stopped: `The command was stopped, because ${why ?? "AgenC ended"}.`,
    unseen: "The command ended, and what it left could not be looked through for links that lead out of its room. So its files stay closed. The next command there looks again before it begins.",
  }[end.why];
  const output = printed.first, output_end = printed.long ? printed.last() : "";
  const said = [how,
    printed.bytes === 0 ? "It printed nothing." : !printed.long ? "data.output is what it printed."
      : `It printed ${many(printed.bytes, "byte")}: data.output is the beginning, data.output_end the end, and ${many(printed.leftOut, "byte")} between them are left out.${end.whole ? ` All of it is in /job/work/${WHOLE}.` : ""}`,
    end.gone > 0 && `${end.gone === 1 ? "1 link" : `${end.gone} links`} led out of the room and ${end.gone === 1 ? "was" : "were"} removed.`,
    end.advice?.replace(OTHER_SITES, names => quoted(names, 120)), wayOn(end, delivery)];
  return { ok: true, text: said.filter(Boolean).join(" "), data: { state: ["ended", "unseen"].includes(end.why) ? "ended" : "stopped", job, ...(end.why === "ended" && { exit_code: end.code }), ...(end.whole && { output_file: `/job/work/${WHOLE}` }),
    ...(printed.bytes > 0 && others({ output, ...(output_end && { output_end }) }, { output: 2 * (FIRST + LAST), output_end: 2 * LAST })) } };
}
