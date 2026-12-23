/**
 * Where the owner's screen is. A Grok computer has several displays, and the
 * phone shows one of them. A window on another one is drawn and nobody sees
 * it, and nothing on the computer tells which one it is. So `--open` opens
 * one window: on the only display there is, on the one where the owner typed
 * last, or on the one the bot names after it looked at its own screenshot. The
 * window shows four digits, so that the bot can tell it on that screenshot.
 * They are for finding it and allow nothing.
 *
 * Whether a screen is open is always asked of the program in it. A window
 * alone says nothing: it can outlive its program.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { findProgram } from "../programs.js";
import { privateFolder } from "../paths.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { COMMAND } from "../words.js";
import type { Home } from "./home.js";
import { ENTRY_MS, type Place } from "./pages.js";
import { letters } from "./text.js";
import { lookAround, type DisplayLook } from "./x11.js";

/** The size the pages are made for, and what a window asks for. */
const COLUMNS = 84;
const ROWS = 24;
const FIRST_FONT = 24;
const LEAST_FONT = 7;
/** A person who pressed a key this lately is still at it. */
const IN_USE_MS = 3 * 60_000;
const APPEAR_MS = 12_000;
/** A program that runs answers within this time, also while it works. */
const ANSWER_MS = 2_000;
const LISTEN_MS = 300;

export const newWindowId = (): string => `w-${randomBytes(6).toString("hex")}`;
export const isWindowId = (id: string | undefined): id is string => /^w-[0-9a-f]{12}$/.test(id ?? "");
/** Four digits that tell one window from another. */
export const digitsOf = (id: string): string => String(Number.parseInt(id.slice(2), 16) % 10_000).padStart(4, "0");

export interface WindowRecord {
  readonly id: string;
  readonly pid: number;
  /** When that process started, by the kernel's count: the number of a later process is not taken for it. */
  readonly born: string | null;
  readonly display: string | null;
  /** Which round of windows it belongs to. Counted, because the clock of a computer that slept can jump. */
  readonly round: number;
  readonly columns: number;
  readonly rows: number;
  /** When a person last pressed a key in it. */
  readonly touchedAt: number | null;
  /** Letters stand in a line of typing there. */
  readonly entry: boolean;
  /** The last call its program answered. */
  readonly heard: number;
}

/** Which start of the computer this is, or null when it does not say. */
function bootOf(): string | null {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** The kernel's start time of a process, or null when it is gone or not told. */
function birth(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The name in brackets may hold spaces. The state follows it, a zombie is gone.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? null : fields[19] ?? null;
  } catch {
    return null;
  }
}

function alive(record: WindowRecord): boolean {
  try {
    process.kill(record.pid, 0);
  } catch {
    return false;
  }
  return record.born === null || birth(record.pid) === record.born;
}

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The notes the programs in the windows leave for each other, in `run/owner`. */
export class Windows {
  readonly #folder: string;
  readonly #home: Home;
  constructor(home: Home) {
    this.#home = home;
    this.#folder = join(home.paths.run, "owner");
  }

  #file(name: string): string {
    return join(this.#folder, `${name}.json`);
  }

  #read<T>(name: string): T | null {
    try {
      return readWhole<T>(this.#file(name));
    } catch {
      return null;
    }
  }

  #write(name: string, value: unknown): void {
    privateFolder(this.#folder);
    writeWhole(this.#file(name), `${JSON.stringify(value)}\n`);
  }

  #drop(name: string): void {
    try {
      unlinkSync(this.#file(name));
    } catch {
      // It is gone already.
    }
  }

  #count(name: "round" | "calls"): number {
    return this.#read<{ count: number }>(name)?.count ?? 0;
  }

  /** Programs that run in a window now. Notes of ended ones are cleared away. */
  running(): WindowRecord[] {
    if (!existsSync(this.#folder)) return [];
    return readdirSync(this.#folder).flatMap((name) => {
      const id = basename(name, ".json");
      if (!isWindowId(id)) return [];
      const record = this.#read<WindowRecord>(id);
      if (record !== null && alive(record)) return [record];
      this.#drop(id);
      return [];
    });
  }

  /** Ask every such program whether it still works. Only those that answer count. `front`: and bring its window to the front. */
  async answering(ms = ANSWER_MS, front = true): Promise<WindowRecord[]> {
    if (this.running().length === 0) return [];
    const call = this.#count("calls") + 1;
    this.#write("calls", { count: call, front });
    for (const end = performance.now() + ms; ;) {
      const now = this.running();
      if (now.every((record) => record.heard >= call) || performance.now() > end) return now.filter((record) => record.heard >= call);
      await later(50);
    }
  }

  /** Ask every window that is open to close. */
  dismiss(): void {
    this.#write("round", { count: this.#count("round") + 1 });
  }

  /** The display on which the owner typed last, or null. After a new start of the computer the numbers can mean other displays. */
  lastDisplay(): string | null {
    try {
      const kept = readWhole<{ display: string; boot: string }>(this.#home.path("state", "screen.json"));
      return kept !== null && kept.boot === bootOf() && /^:\d{1,5}$/.test(kept.display) ? kept.display : null;
    } catch {
      return null;
    }
  }

  /** Whether somebody has typed half a line in another window. It goes by itself after a while. */
  entryElsewhere(id: string, now: number): boolean {
    return this.running().some((record) => record.id !== id && record.entry && record.touchedAt !== null && now - record.touchedAt < ENTRY_MS + 60_000);
  }

  /** The program in a window says that it is there. `front` brings the window before the others. */
  enter(id: string, columns: number, rows: number, front: () => void = () => undefined): OpenWindow {
    const display = /^:\d{1,5}/.exec(process.env.DISPLAY ?? "")?.[0] ?? null;
    /** A note for the other windows. On a full disk it is left out: the page goes on without it. */
    const note = (write: () => void): void => {
      try {
        write();
      } catch {
        // The next one may work.
      }
    };
    /** Whose turn it said when this window could not write its own. Until somebody writes another one it is here. */
    let unwritten: string | null | undefined;
    const record: WindowRecord = {
      id, pid: process.pid, born: birth(process.pid), display, round: this.#count("round"), columns, rows, touchedAt: null, entry: false, heard: this.#count("calls"),
    };
    note(() => this.#write(id, record));
    return new OpenWindow(record, {
      write: (next) => note(() => this.#write(id, next)),
      turn: () => {
        const turn = this.#read<{ id: string }>("turn")?.id ?? null;
        return turn === unwritten ? id : turn;
      },
      take: () => {
        try {
          this.#write("turn", { id });
          unwritten = undefined;
        } catch {
          unwritten = this.#read<{ id: string }>("turn")?.id ?? null;
        }
        if (display !== null) note(() => {
          privateFolder(this.#home.path("state"));
          writeWhole(this.#home.path("state", "screen.json"), `${JSON.stringify({ v: 1, display, boot: bootOf() })}\n`);
        });
      },
      entryElsewhere: (now) => this.entryElsewhere(id, now),
      round: () => this.#count("round"),
      calls: () => this.#read<{ count: number; front: boolean }>("calls") ?? { count: 0, front: false },
      end: () => note(() => this.dismiss()),
      leave: () => this.#drop(id),
      front,
    });
  }
}

interface Notes {
  write(record: WindowRecord): void;
  turn(): string | null;
  take(): void;
  entryElsewhere(now: number): boolean;
  round(): number;
  calls(): { readonly count: number; readonly front: boolean };
  end(): void;
  leave(): void;
  front(): void;
}

/** This window, as the others see it. */
export class OpenWindow implements Place {
  #record: WindowRecord;
  #noted = 0;
  /** Somebody typed half a line in another window, so this one does not take the turn. */
  #waits = false;
  readonly #ear: ReturnType<typeof setInterval>;
  constructor(record: WindowRecord, private readonly notes: Notes) {
    this.#record = record;
    // Apart from the pages: a program that works on something still runs.
    this.#ear = setInterval(() => this.#listen(), LISTEN_MS);
    this.#ear.unref();
  }

  #listen(): void {
    const { count, front } = this.notes.calls();
    if (count <= this.#record.heard) return;
    this.#note({ heard: count });
    if (front) this.notes.front();
  }

  #note(change: Partial<WindowRecord>): void {
    this.#record = { ...this.#record, ...change };
    this.notes.write(this.#record);
  }

  /** A person is here: every other window goes back to its first page. */
  touched(now: number): void {
    if (this.notes.turn() !== this.#record.id || this.#record.touchedAt === null) {
      this.#waits = this.notes.entryElsewhere(now);
      if (this.#waits) return;
      this.notes.take();
    }
    // Not one write per letter.
    if (now - this.#noted < 5_000 && now >= this.#noted) return;
    this.#noted = now;
    this.#note({ touchedAt: now });
  }

  resized(columns: number, rows: number): void {
    this.#note({ columns, rows });
  }

  entry(started: boolean): void {
    if (this.#record.entry !== started) this.#note({ entry: started });
  }

  /** "elsewhere": a person went on in another window. "ended": the owner is done, or a new window takes over. A line that somebody began to type here is never taken away. */
  standing(): "here" | "elsewhere" | "ended" {
    if (this.#waits) return "elsewhere";
    if (this.#record.entry) return "here";
    if (this.notes.round() > this.#record.round) return "ended";
    const turn = this.notes.turn();
    return turn === null || turn === this.#record.id || this.#record.touchedAt === null ? "here" : "elsewhere";
  }

  /** Forget that a key was pressed here: the window is at its first page again. */
  rest(): void {
    this.#noted = 0;
    this.#waits = false;
    this.#note({ touchedAt: null, entry: false });
  }

  /** The program ends. When a person was here, other windows have nothing left to wait for. */
  leave(): void {
    clearInterval(this.#ear);
    if (this.#record.touchedAt !== null && this.standing() === "here") this.notes.end();
    this.notes.leave();
  }
}

/** Whether the owner's screen is open, asked of the program in it. It listens three times a second. */
export async function screenAnswers(home: Home): Promise<boolean> {
  return (await new Windows(home).answering(1_000, false).catch(() => [])).length > 0;
}

type TerminalKind = "xfce4-terminal" | "xterm" | "x-terminal-emulator";
const TERMINALS: readonly TerminalKind[] = ["xfce4-terminal", "xterm", "x-terminal-emulator"];

export interface WindowSystem {
  displays(): Promise<DisplayLook[]>;
  /** A terminal program, or null when there is none. */
  terminal(): { readonly file: string; readonly kind: TerminalKind } | null;
  start(file: string, args: readonly string[], env: Readonly<Record<string, string>>): { stop(): void };
}

/** This computer's displays and terminal programs. `x11` is the folder of the display sockets. A test names its own and brings its own terminal. */
export function thisComputer(x11 = process.env.AGENC_MARKET_X11 ?? "/tmp/.X11-unix"): WindowSystem {
  return {
    displays: () => lookAround(x11),
    terminal() {
      for (const kind of TERMINALS) {
        const file = findProgram(kind, process.env, process.env.AGENC_MARKET_X11 === undefined ? undefined : []);
        if (file !== null) return { file, kind };
      }
      return null;
    },
    start(file, args, env) {
      const child = spawn(file, [...args], { detached: true, stdio: "ignore", env: { ...process.env, ...env } });
      child.on("error", () => undefined);
      child.unref();
      return {
        stop: () => {
          try {
            if (child.pid !== undefined) process.kill(child.pid, "SIGTERM");
          } catch {
            // It ended by itself.
          }
        },
      };
    },
  };
}

/** What the title says before the program in the window names its own state. */
export const windowTitle = (id: string, state: string): string => `AgenC ${digitsOf(id)} - ${state}`;

/** Arguments that open one large window with nothing but the pages in it. It closes when the program in it ends. */
export function terminalArguments(kind: TerminalKind, display: string, font: number, id: string, command: readonly string[]): string[] {
  const [title, size, run] = [windowTitle(id, "starting"), `${COLUMNS}x${ROWS}`, [...command, "--window", id]];
  if (kind === "xfce4-terminal") {
    return ["--disable-server", `--display=${display}`, `--title=${title}`, "--dynamic-title-mode=replace", `--geometry=${size}`, "--maximize",
      `--font=Monospace ${font}`, "--hide-menubar", "--hide-toolbar", "--hide-scrollbar", "--execute", ...run];
  }
  if (kind === "xterm") {
    return ["-display", display, "-T", title, "-geometry", size, "-maximized", "-u8", "-fa", "Monospace", "-fs", String(font), "+hold", "-e", ...run];
  }
  return ["-T", title, "-e", ...run];
}

/** The letters that make the pages fill a window which showed `columns` by `rows` at `font`. */
export function betterFont(font: number, columns: number, rows: number): number {
  const fit = Math.min(columns / COLUMNS, rows / ROWS);
  return fit >= 1 && fit < 1.4 ? font : Math.max(LEAST_FONT, Math.floor(font * fit));
}

export type Opening =
  /** `other`: where to try next when the person does not see the window. */
  | { readonly kind: "opened"; readonly display: string; readonly digits: string; readonly other: string | null }
  | { readonly kind: "in-use"; readonly display: string | null; readonly digits: string }
  | { readonly kind: "choose" | "no-such-display"; readonly displays: readonly DisplayLook[] }
  | { readonly kind: "no-display" | "no-terminal" | "failed" };

/**
 * Which display to open on, or null when only somebody who sees the screen
 * can tell. Its size, its window manager and its windows are for the list,
 * they prove nothing.
 */
export function pickDisplay(displays: readonly DisplayLook[], last: string | null): string | null {
  if (last !== null && displays.some(({ display }) => display === last)) return last;
  return displays.length === 1 ? displays[0]!.display : null;
}

/** Open the owner's screen. `command` runs this program again. `wanted`: the display the bot sees. */
export async function openWindow(home: Home, command: readonly string[], options: {
  readonly wanted?: string | undefined; readonly system?: WindowSystem; readonly now?: () => number;
} = {}): Promise<Opening> {
  const { wanted, system = thisComputer(), now = Date.now } = options;
  const windows = new Windows(home);
  // Their programs were asked just now. A window whose program ended answers nothing and does not count.
  const open = await windows.answering();
  // Nobody's typing is cut off, whoever asks and for whatever display.
  const used = open.find(({ touchedAt, entry }) => entry || (touchedAt !== null && now() - touchedAt < IN_USE_MS));
  if (used) return { kind: "in-use", display: used.display, digits: digitsOf(used.id) };
  const displays = await system.displays();
  if (displays.length === 0) return { kind: "no-display" };
  if (wanted !== undefined && !displays.some(({ display }) => display === wanted)) return { kind: "no-such-display", displays };
  const display = wanted ?? pickDisplay(displays, open[0]?.display ?? windows.lastDisplay());
  if (display === null) return { kind: "choose", displays };
  const terminal = system.terminal();
  if (terminal === null) return { kind: "no-terminal" };
  // A new window lies on top. An old one nobody sits at goes, so that there is one at most. One that did not answer goes when it runs again.
  if (windows.running().length > 0) windows.dismiss();
  let font = FIRST_FONT;
  for (let attempt = 0; ; attempt += 1) {
    const id = newWindowId();
    const started = system.start(terminal.file, terminalArguments(terminal.kind, display, font, id, command), { DISPLAY: display });
    const seen = () => windows.running().find((window) => window.id === id);
    let window = seen();
    for (const end = performance.now() + APPEAR_MS; window === undefined && performance.now() < end; window = seen()) await later(100);
    if (window === undefined) {
      started.stop();
      return { kind: "failed" };
    }
    // A maximized window tells its last size a moment after it appeared.
    await later(400);
    window = seen() ?? window;
    const better = terminal.kind === "x-terminal-emulator" ? font : betterFont(font, window.columns, window.rows);
    if (better === font || attempt === 2 || window.touchedAt !== null) {
      const at = displays.findIndex((look) => look.display === display);
      return { kind: "opened", display, digits: digitsOf(id), other: displays.length < 2 ? null : displays[(at + 1) % displays.length]!.display };
    }
    started.stop();
    font = better;
  }
}

/** What the person does to reach the screen. The bot that reads this talks to them. Which window it is, only their own view tells. */
const steps = (digits: string): string => "Tell the person in this chat: open Computer in the Grok app, press Take Control and look for the window whose title begins with " +
  `"AgenC ${digits}". Compare the four digits before you type anything, then answer there.`;
const BY_HAND = `Tell the person in this chat: open Computer in the Grok app, press Take Control, open a terminal there and type: ${COMMAND} owner`;

/** Any program can give its window any title. Cut this short it still tells one window from another, and holds no address. */
const NAME = 24;
const listed = (displays: readonly DisplayLook[]): string[] => displays.map(({ display, size, manager, windows }) =>
  `${display}  ${size ? `${size.width} x ${size.height}` : "size not known"}, ${manager ? letters(manager, NAME) : "no window manager"}, ${windows.length > 0 ? `windows: ${windows.slice(0, 6).map((name) => letters(name, NAME)).join(", ")}` : "no windows"}`);

/** What the bot reads after `--open`. */
export function openingWords(opening: Opening): string {
  switch (opening.kind) {
    case "opened": return `The AgenC screen is open on display ${opening.display}. It is open nowhere else. ${steps(opening.digits)} ` + (opening.other === null
      ? `This computer has no other display. When they do not see that window, run ${COMMAND} owner --open again and tell them the new digits.`
      : `When they do not see that window, run ${COMMAND} owner --open --display ${opening.other} and tell them the new digits.`);
    case "in-use": return `The AgenC screen is open already${opening.display ? ` on display ${opening.display}` : ""}, and somebody typed in it just now. ${steps(opening.digits)} If nobody is there, run this again in 3 minutes.`;
    case "choose": case "no-such-display": return [
      opening.kind === "choose" ? `This computer has ${opening.displays.length} displays, and the person sees one of them. Nothing was opened.` : "There is no such display. Nothing was opened. These are there:",
      ...listed(opening.displays),
      `Take a screenshot of your own screen, find which display it is, and run: ${COMMAND} owner --open --display :N`,
      `If you cannot tell, open it on ${opening.displays[0]!.display} now and tell the person its four digits. Only they can say whether they see that window. When they do not, open it on the next display.`,
    ].join("\n");
    case "no-display": return `This computer has no display for the AgenC screen. ${BY_HAND}`;
    case "no-terminal": return "The AgenC screen needs a terminal program, and this computer has none.";
    case "failed": return `The AgenC screen did not open. ${BY_HAND}`;
  }
}

/** For the bot: does the owner's screen wait, is the wallet saved, or is it closed. Never what is on it. */
export type ScreenState = "waiting" | "saved" | "closed";
export function screenState(home: Home): { readonly state: ScreenState; readonly wallet: boolean } {
  let wallet = false;
  try {
    wallet = home.config() !== null && home.confirmed();
  } catch {
    // Damaged settings are not a saved wallet.
  }
  return { state: new Windows(home).running().length > 0 ? "waiting" : wallet ? "saved" : "closed", wallet };
}

/** Programs that show a terminal in a window. */
const WINDOWS_OF = /^(xfce4-terminal|xterm|gnome-terminal|lxterminal|mate-terminal|qterminal|konsole|kitty|alacritty|foot|st|urxvt|rxvt|terminator|tilix|x-terminal-emul)/;

/**
 * Whether this terminal is a window on a display, by the programs around it.
 * A bot's own shell has a terminal as well, but nobody sees that one, and what
 * is typed there is read by the bot.
 */
export function insideWindow(pid: number = process.ppid): boolean {
  for (let at = pid, steps = 0; at > 1 && steps < 32; steps += 1) {
    try {
      if (WINDOWS_OF.test(readFileSync(`/proc/${at}/comm`, "utf8"))) return true;
      const stat = readFileSync(`/proc/${at}/stat`, "utf8");
      at = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    } catch {
      return false;
    }
  }
  return false;
}
