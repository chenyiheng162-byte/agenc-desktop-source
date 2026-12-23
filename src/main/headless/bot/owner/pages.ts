/**
 * The owner's pages in a terminal: 70 by 24 is the size they are made for,
 * 60 by 18 the smallest they work in, or 46 by 30 on a phone held upright. A
 * page is drawn whole, takes one answer and is gone. Only plain letters and
 * simple attributes are used, so it looks the same in every terminal, and
 * everything works with a phone's keyboard (letters, digits, Return) or a tap.
 */
import { fstatSync } from "node:fs";
import { KeyReader, type Key } from "./keys.js";
import { fold } from "./text.js";

export const MIN_COLUMNS = 60;
export const MIN_ROWS = 18;
/** A narrow window is enough when it is this tall. */
const UPRIGHT_COLUMNS = 46;
const UPRIGHT_ROWS = 30;
/** Lines stay readable: a wider window does not make them longer. */
const MAX_WIDTH = 78;
/** Keys that were still on their way when a page appeared are not its answer. */
const SETTLE_MS = 400;
/** How long the rest of a cut control sequence may take. */
const ESCAPE_MS = 150;
/** What somebody typed and left standing goes after this time, also on a page that waits longer. */
export const ENTRY_MS = 10 * 60_000;
/** Rows under a line of typing, there from the start, so that no page grows while somebody types. */
const HINT_ROWS = 2;

export interface TerminalPort {
  readonly columns: number;
  readonly rows: number;
  write(text: string): void;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onResize(listener: () => void): () => void;
  /** The window was closed or the line went dead. */
  onGone(listener: () => void): () => void;
  open(): void;
  close(): void;
}

/**
 * gone: the window was closed. quit: Ctrl+C. idle: nobody pressed a key for
 * the page's time. stop: the S key. elsewhere: the person went on in another
 * window. ended: this window is no longer needed.
 */
export type InterruptReason = "gone" | "quit" | "idle" | "stop" | "elsewhere" | "ended";
/** Which of several windows the person is at. */
export interface Place {
  touched(now: number): void;
  standing(): "here" | "elsewhere" | "ended";
  resized(columns: number, rows: number): void;
  /** Letters stand in a line of typing. Nobody else takes this window away meanwhile. */
  entry(started: boolean): void;
}

/** What the window's title says about the program in it. */
export type WindowState = "waiting for you" | "working" | "closed";

/** A page ended without an answer. It never counts as one. */
export class Interrupted extends Error {
  constructor(readonly reason: InterruptReason) {
    super(`The page ended: ${reason}.`);
    this.name = "Interrupted";
  }
}

/** The window changed its size, and what this page was about has to be read again from its first part. */
export class ReadAgain extends Error {
  constructor() {
    super("The window changed its size.");
    this.name = "ReadAgain";
  }
}

/** What a page is about changed while it stood there (`PageBase.over`). Nothing typed on it counts. */
export class PageOver extends Error {
  constructor() {
    super("What this page is about has changed.");
    this.name = "PageOver";
  }
}

/** picture: dark on light whatever the terminal's colours are, for a code that a camera reads. */
export type Tone = "plain" | "strong" | "alarm" | "good" | "picture";
export interface Line {
  readonly text: string;
  readonly tone?: Tone;
  /** Columns the following rows of a folded line move in. */
  readonly hang?: number;
  /** In front of every row, so that somebody's text is told from this program's own lines on every part of a long page. */
  readonly lead?: string;
}
export type Body = readonly (string | Line)[];

export interface Option<T> {
  readonly value: T;
  readonly label: string;
  /** The key that picks it, besides moving to it. */
  readonly key: string;
}

interface PageBase {
  readonly title: string;
  /** A function is asked again every second, for what counts down. */
  readonly body: Body | (() => Body);
  /** Milliseconds without a key after which the page ends, or null: it waits as long as it takes. */
  readonly idleMs: number | null;
  /** No empty rows around the title and the help, for a body that needs all of the window. */
  readonly dense?: boolean;
  /** Asked twice a second. Once it says yes the page ends with PageOver. */
  readonly over?: () => boolean;
}

export interface ChoicePage<T> extends PageBase {
  /** A function is asked again with the body. It may change what an option says, never which one stands where. */
  readonly options: readonly Option<T>[] | (() => readonly Option<T>[]);
  /** Which option Return picks when nobody moved. */
  readonly preselected?: number;
  /** Options that count only once every part of a long body was on the screen. */
  readonly needsAll?: readonly T[];
  /** Ends the page with this answer once its time has come, by the wall clock. */
  readonly expires?: { readonly at: number; readonly value: T };
}

export interface FieldPage extends PageBase {
  readonly label: string;
  readonly hidden: boolean;
  /** Longest input. */
  readonly max: number;
  /** Up to two rows under the field, drawn from how much was typed. Never the text of a hidden field. */
  readonly hint: (length: number, note: string | null) => string;
  /** What stands in a visible line already, to be changed. */
  readonly given?: string;
  /** Text from the clipboard counts. Only for what nobody can type, and never for a secret of the owner. */
  readonly paste?: boolean;
  /** Asked when the window changed its size: may this page stay? If not, it ends with ReadAgain and what was typed is gone. */
  readonly stays?: () => boolean;
}

export interface Status {
  /** "No wallet", "Locked", "Open". */
  readonly wallet: string;
  /** What is at risk now, and up to what. Null while there is nothing to say. */
  readonly risk: string | null;
  /** There is something the S key can stop. */
  readonly canStop: boolean;
}

/** A window with fewer rows goes without the empty ones around the title and the help. */
const AIRY_ROWS = 22;

const CSI = "\x1b[";
/** Only this program tells the terminal what to do, never a text on a page, wherever it came from. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g;
const TONES: Record<Tone | "bar" | "picked", string> = {
  plain: "", strong: "1", alarm: "1;37;41", good: "1", picture: "38;5;16;48;5;231", bar: "7", picked: "1;7",
};

function styled(text: string, tone: keyof typeof TONES): string {
  return TONES[tone] === "" ? text : `${CSI}${TONES[tone]}m${text}${CSI}0m`;
}

interface Row { readonly text: string; readonly tone: keyof typeof TONES }

export class Ui {
  readonly #terminal: TerminalPort;
  readonly #status: () => Status;
  readonly #now: () => number;
  readonly #place: Place | null;
  readonly #title: ((state: WindowState) => string) | null;
  /** First in the line on top of every page. */
  readonly #name: string;
  #titled = "";
  readonly #reader = new KeyReader();
  readonly #off: (() => void)[] = [];
  /** Keys typed ahead, for the next field. */
  #queue: Key[] = [];
  #onKey: ((key: Key) => void) | null = null;
  #onResize: (() => void) | null = null;
  #onGone: (() => void) | null = null;
  #gone = false;
  #quit = false;
  #shown: string[] = [];
  #escapeTimer: ReturnType<typeof setTimeout> | null = null;
  #redraw: () => void = () => {};
  #stoppable = false;
  /** The page is not whole on the screen, so nothing typed counts. */
  #cut = false;
  #dense = false;
  /** Keys pressed while the program works belong to no page. */
  #deaf = false;
  /** The last key, by the wall clock: a computer that slept did not count the seconds. */
  #touchedAt: number;

  constructor(terminal: TerminalPort, status: () => Status, now: () => number = Date.now, place: Place | null = null,
    title: ((state: WindowState) => string) | null = null, name = "AgenC Market screen") {
    this.#terminal = terminal;
    this.#status = status;
    this.#now = now;
    this.#place = place;
    this.#title = title;
    this.#name = name;
    this.#touchedAt = now();
    terminal.open();
    terminal.write(`${CSI}?1049h${CSI}?25l${CSI}?1000h${CSI}?1006h${CSI}?2004h${CSI}2J`);
    this.#off.push(
      terminal.onData((chunk) => this.#data(chunk)),
      terminal.onResize(() => {
        this.#shown = [];
        this.#place?.resized(terminal.columns, terminal.rows);
        this.#onResize?.();
        this.#redraw();
      }),
      terminal.onGone(() => {
        this.#gone = true;
        this.#onGone?.();
      }),
    );
  }

  close(): void {
    for (const off of this.#off.splice(0)) off();
    if (this.#escapeTimer) clearTimeout(this.#escapeTimer);
    this.#queue = [];
    this.#retitle("closed");
    if (!this.#gone) this.#terminal.write(`${CSI}?2004l${CSI}?1006l${CSI}?1000l${CSI}?25h${CSI}?1049l`);
    this.#terminal.close();
  }

  /** A title that stayed behind on a window would say that somebody still listens. */
  #retitle(state: WindowState): void {
    const title = this.#title?.(state) ?? "";
    if (title === this.#titled || this.#gone) return;
    this.#titled = title;
    this.#terminal.write(`\x1b]2;${title}\x07`);
  }

  /** Draw the status again, on whatever page is up. */
  refresh(): void {
    this.#redraw();
  }

  get tooSmall(): boolean {
    const { columns, rows } = this.#terminal;
    return columns < UPRIGHT_COLUMNS || rows < MIN_ROWS || (columns < MIN_COLUMNS && rows < UPRIGHT_ROWS);
  }

  /** On an upright phone what is at risk and the help take two rows each. */
  get #upright(): boolean {
    return this.#terminal.columns < MIN_COLUMNS;
  }

  /** Say what is going on. Nothing can be answered here. */
  busy(title: string, body: Body): void {
    this.#retitle("working");
    this.#dense = false;
    this.#onKey = null;
    this.#queue = [];
    this.#deaf = true;
    this.#stoppable = false;
    this.#redraw = () => this.#draw(title, this.#fold(body).slice(-Math.max(1, this.#bodyRows(title))), [], "Please wait.");
    this.#redraw();
  }

  /** Something to read. Any key or tap goes on. */
  read(page: PageBase & { readonly next?: string }): Promise<void> {
    return this.choose({ ...page, options: [{ value: undefined, label: page.next ?? "Go on", key: "" }], anyKey: true });
  }

  /** One answer out of a few. Return takes the marked one. */
  choose<T>(page: ChoicePage<T> & { readonly anyKey?: boolean }): Promise<T> {
    let at = page.preselected ?? 0;
    let part = 0;
    let seen = 1;
    let notice: string | null = null;
    const optionsNow = (): readonly Option<T>[] => typeof page.options === "function" ? page.options() : page.options;
    const layout = () => {
      const lines = this.#fold(page.body);
      const labels = optionsNow().map((option) => fold(option.key === "" ? option.label : `${option.key.toUpperCase()}  ${option.label}`, this.#terminal.columns - 5, option.key === "" ? 0 : 3));
      const used = labels.reduce((rows, label) => rows + label.length, 0);
      const space = this.#bodyRows(page.title);
      // Options sit apart when there is room, so that a finger finds one.
      const wide = lines.length + used + labels.length - 1 <= space;
      const room = Math.max(3, space - used - (wide ? labels.length - 1 : 0));
      const parts = Math.max(1, Math.ceil(lines.length / room));
      return { lines, labels, wide, room, parts };
    };
    const optionAt = new Map<number, number>();
    const draw = () => {
      this.#dense = page.dense === true;
      this.#stoppable = page.anyKey !== true;
      const { lines, labels, wide, room, parts } = layout();
      part = Math.min(part, parts - 1);
      seen = Math.max(seen, part + 1);
      const rows: Row[] = lines.slice(part * room, (part + 1) * room);
      const foot: { row: Row; option: number }[] = [];
      labels.forEach((label, index) => {
        label.forEach((text, row) => foot.push({ row: { text: `${index === at && row === 0 ? ">" : " "} ${text} `, tone: index === at ? "picked" : "plain" }, option: index }));
        if (wide && index < labels.length - 1) foot.push({ row: { text: "", tone: "plain" }, option: index });
      });
      const help = notice ?? (parts > 1
        ? `Part ${part + 1} of ${parts}. Space shows the next part.`
        : page.anyKey ? "Press any key." : "Tap one, press its letter, or Return for the marked one.");
      const first = this.#draw(page.title, rows, foot.map((entry) => entry.row), help, parts > 1 ? ` (${part + 1}/${parts})` : "");
      optionAt.clear();
      foot.forEach((entry, index) => optionAt.set(first + index, entry.option));
    };
    // In a window of another size the parts are cut elsewhere, so all of it has to be seen again.
    const resized = () => {
      part = 0;
      seen = 1;
    };
    return this.#wait<T>({ idleMs: page.idleMs, expires: page.expires, live: typeof page.body === "function", over: page.over }, draw, SETTLE_MS, (key, done, stop) => {
      notice = null;
      const options = optionsNow();
      const pick = (index: number) => {
        const option = options[index]!;
        if (page.needsAll?.includes(option.value) && seen < layout().parts) {
          notice = "Read all of it first. Space shows the next part.";
          draw();
          return;
        }
        done(option.value);
      };
      const more = (step: number) => {
        const { parts } = layout();
        part = Math.min(parts - 1, Math.max(0, part + step));
      };
      if (key.kind === "tap") {
        const option = optionAt.get(key.y);
        if (option !== undefined) pick(option);
        else if (page.anyKey) done(options[0]!.value);
        else if (layout().parts > 1) {
          part = (part + 1) % layout().parts;
          draw();
        }
        return;
      }
      if (key.kind === "char") {
        const letter = String.fromCharCode(key.code).toLowerCase();
        const { parts } = layout();
        if (letter === " " && parts > 1) {
          part = (part + 1) % parts;
          draw();
          return;
        }
        const index = options.findIndex((option) => option.key.toLowerCase() === letter);
        if (index !== -1) pick(index);
        else if (page.anyKey) done(options[0]!.value);
        else if (letter === "s" && this.#status().canStop) stop();
        return;
      }
      if (key.kind === "enter") {
        pick(at);
        return;
      }
      if (key.kind === "up" || key.kind === "down") {
        const step = key.kind === "down" ? 1 : -1;
        const next = at + step;
        // Past the first or last option the arrows turn the parts of a long text.
        if (next >= 0 && next < options.length) at = next;
        else more(step);
        draw();
        return;
      }
      if (page.anyKey && key.kind !== "paste" && key.kind !== "pasted" && key.kind !== "foreign") done(options[0]!.value);
    }, resized);
  }

  /**
   * A line the person types. Return hands it over; Return on an empty line
   * goes back (null). The caller owns the bytes and clears them.
   */
  field(page: FieldPage): Promise<Buffer | null> {
    const bytes = Buffer.alloc(page.max);
    let length = page.hidden || page.given === undefined ? 0 : bytes.write(page.given, "latin1");
    let note: string | null = null;
    let started = false;
    const noticed = () => {
      if (started === length > 0) return;
      started = !started;
      this.#place?.entry(started);
    };
    const clear = () => {
      bytes.fill(0);
      length = 0;
      noticed();
    };
    /** Half a line that was left standing goes, however the time went by. */
    const left = (quiet: number): boolean => {
      if (length === 0 || quiet < ENTRY_MS) return false;
      clear();
      note = "Nobody typed for a while, so the line is empty again.";
      return true;
    };
    const draw = () => {
      left(this.#now() - this.#touchedAt);
      this.#dense = page.dense === true;
      this.#stoppable = false;
      const width = this.#width();
      const lead = `${page.label}: `;
      const room = width - lead.length;
      // A hidden field shows that keys arrive, not what they are. All of a visible one is there, however long it is.
      const shown = `${page.hidden ? "" : bytes.toString("latin1", 0, length)}_`;
      const rows: Row[] = Array.from({ length: Math.ceil(shown.length / room) }, (_, row) =>
        ({ text: (row === 0 ? lead : " ".repeat(lead.length)) + shown.slice(row * room, (row + 1) * room), tone: "strong" }));
      const hint = fold(page.hint(length, note), width);
      for (let row = 0; row < HINT_ROWS; row += 1) rows.push({ text: hint[row] ?? "", tone: "plain" });
      this.#draw(page.title, this.#fold(page.body), rows, "Return sends it. Return on an empty line goes back.");
    };
    const resized = () => {
      if (!this.tooSmall && page.stays?.() === false) throw new ReadAgain();
    };
    noticed();
    // Drawn again by itself, because a line that was left standing goes after a while.
    return this.#wait<Buffer | null>({ idleMs: page.idleMs, live: true, over: page.over }, draw, 0, (key, done, _stop, quiet) => {
      note = null;
      if (left(quiet)) {
        // The computer slept, and this key was meant for the line of before.
        draw();
        return;
      }
      if (key.kind === "enter") {
        const answer = length === 0 ? null : Buffer.from(bytes.subarray(0, length));
        clear();
        done(answer);
        return;
      }
      if (key.kind === "char" || (key.kind === "pasted" && page.paste)) {
        if (length < page.max) bytes[length++] = key.code;
        else note = "That is as long as it can be.";
      } else if (key.kind === "erase") {
        if (length > 0) bytes[--length] = 0;
      } else if (key.kind === "escape") {
        clear();
        done(null);
        return;
      } else if (key.kind === "foreign") {
        // In a hidden line a letter that was left out would be missing next time on another keyboard. In a visible one it can be seen.
        if (page.hidden) clear();
        note = `Only English letters, digits, spaces and signs work here.${page.hidden ? " The line is empty again." : ""}`;
      } else if (key.kind === "paste") {
        clear();
        if (!page.paste) note = "Please type it. Nothing is taken from the clipboard.";
      } else return;
      noticed();
      draw();
    }, resized).finally(clear);
  }

  #wait<T>(
    page: { readonly idleMs: number | null; readonly expires?: { readonly at: number; readonly value: T }; readonly live: boolean; readonly over?: () => boolean },
    draw: () => void,
    settleMs: number,
    /** `quiet`: how long nobody had pressed a key before this one. */
    onKey: (key: Key, done: (value: T) => void, stop: () => void, quiet: number) => void,
    onResize: () => void = () => {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.#gone) {
        reject(new Interrupted("gone"));
        return;
      }
      const from = this.#now();
      this.#touchedAt = from;
      let settled = false;
      const settling = settleMs > 0 ? performance.now() + settleMs : 0;
      if (settleMs > 0) this.#queue = [];
      const finish = (run: () => void) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        this.#onKey = null;
        this.#onResize = null;
        this.#onGone = null;
        run();
      };
      const fail = (reason: InterruptReason) => finish(() => reject(new Interrupted(reason)));
      const take = (key: Key) => {
        const quiet = this.#now() - this.#touchedAt;
        // After a sleep a key can come before the clock below has run once. The page is over all the same.
        if (page.idleMs !== null && quiet >= page.idleMs && key.kind !== "quit") {
          fail("idle");
          return;
        }
        this.#touchedAt = this.#now();
        this.#place?.touched(this.#touchedAt);
        // Another window has the turn, and somebody types there.
        if (this.#place?.standing() === "elsewhere") {
          fail("elsewhere");
          return;
        }
        if (key.kind === "quit") {
          fail("quit");
          return;
        }
        // The question may have changed since the last look.
        if (page.over?.()) {
          finish(() => reject(new PageOver()));
          return;
        }
        // What cannot be read cannot be answered.
        if (this.tooSmall || this.#cut || performance.now() < settling) return;
        onKey(key, (value) => finish(() => resolve(value)), () => fail("stop"), quiet);
      };
      let beats = 0;
      const timer = setInterval(() => {
        const at = this.#now();
        const standing = this.#place?.standing() ?? "here";
        if (standing !== "here") fail(standing);
        else if (page.over?.()) finish(() => reject(new PageOver()));
        else if (page.expires && at >= page.expires.at) finish(() => resolve(page.expires!.value));
        else if (page.idleMs !== null && at - this.#touchedAt >= page.idleMs) fail("idle");
        else if (page.live && (beats += 1) % 2 === 0) draw();
      }, 500);
      this.#retitle("waiting for you");
      this.#deaf = false;
      this.#onGone = () => fail("gone");
      this.#onResize = () => {
        try {
          onResize();
        } catch (error) {
          finish(() => reject(error as Error));
        }
      };
      this.#redraw = draw;
      draw();
      this.#onKey = take;
      if (this.#quit) {
        this.#quit = false;
        fail("quit");
        return;
      }
      while (!settled && this.#queue.length > 0) take(this.#queue.shift()!);
    });
  }

  #data(chunk: Uint8Array): void {
    if (this.#escapeTimer) clearTimeout(this.#escapeTimer);
    this.#escapeTimer = null;
    try {
      this.#keys(this.#reader.push(chunk));
    } finally {
      // A passphrase passes through here.
      chunk.fill(0);
    }
    if (this.#reader.waiting) {
      this.#escapeTimer = setTimeout(() => this.#keys(this.#reader.flush()), ESCAPE_MS);
    }
  }

  #keys(keys: Key[]): void {
    for (const key of keys) {
      if (this.#onKey) this.#onKey(key);
      // Ctrl+C while the program works counts for the next page.
      else if (key.kind === "quit") this.#quit = true;
      else if (!this.#deaf && this.#queue.length < 256) this.#queue.push(key);
    }
  }

  #width(): number {
    return Math.min(this.#terminal.columns - 2, MAX_WIDTH);
  }

  get #airy(): boolean {
    return !this.#dense && this.#terminal.rows >= AIRY_ROWS;
  }

  /** The window as it is now. */
  get size(): { readonly columns: number; readonly rows: number } {
    return { columns: this.#terminal.columns, rows: this.#terminal.rows };
  }

  /** A title that is longer than the window goes on in a second row. */
  #titleRows(title: string, part = ""): string[] {
    const rows = fold(title, this.#terminal.columns - 2 - (part === "" ? 0 : 8));
    const [first, second] = [rows[0]!, rows[1] ?? null];
    return second === null ? [first + part] : [first, second + part];
  }

  /** Rows for the body and the options: all but the bar, what is at risk, the title, the help and the air between them. */
  #bodyRows(title: string): number {
    return this.#terminal.rows - (this.#upright ? 5 : 3) - this.#titleRows(title, " (1/9)").length - (this.#airy ? 3 : 0);
  }

  /** Whether all of a page's body shows in the window as it is now, above a line of typing or above so many options. */
  fits(title: string, body: Body, foot = 1 + HINT_ROWS): boolean {
    return this.#fold(body).length <= this.#bodyRows(title) - foot;
  }

  #fold(body: Body | (() => Body)): Row[] {
    return (typeof body === "function" ? body() : body).flatMap((entry) => {
      const line: Line = typeof entry === "string" ? { text: entry } : entry;
      const lead = line.lead ?? "";
      return fold(line.text, this.#width() - lead.length, line.hang ?? 0).map((text) => ({ text: (lead + text).trimEnd(), tone: line.tone ?? "plain" }));
    });
  }

  /** Draws one page and says in which row its foot starts. `part`: which part of a long body this is, for the title. */
  #draw(title: string, body: readonly Row[], foot: readonly Row[], help: string, part = ""): number {
    const { columns, rows } = this.#terminal;
    const room = this.#bodyRows(title) - foot.length;
    const air: Row[] = this.#airy ? [{ text: "", tone: "plain" }] : [];
    this.#cut = body.length > room;
    if (this.tooSmall || this.#cut) {
      const words = `This window is too small: ${columns} x ${rows}. It needs ${this.tooSmall ? `${MIN_COLUMNS} x ${MIN_ROWS}` : `${columns} x ${rows + body.length - room}`} ` +
        "letters or more. Make the window larger or its letters smaller (Ctrl and -). Nothing is lost. This screen then goes on by itself.";
      this.#paint(fold(words, Math.max(1, columns - 1)).slice(0, Math.max(0, rows)).map((text) => ({ text, tone: "plain" })), columns, rows);
      return -1;
    }
    const status = this.#status();
    const inner = columns - 2;
    const wallet = `Wallet: ${status.wallet}`;
    const bar = ` ${this.#name.slice(0, inner - wallet.length - 1).padEnd(inner - wallet.length)}${wallet} `;
    const helps = fold(help, inner).slice(0, this.#upright ? 2 : 1);
    if (this.#upright) while (helps.length < 2) helps.push("");
    const page: Row[] = [
      { text: bar, tone: "bar" },
      ...this.#riskRows(status, inner).map((text): Row => ({ text: ` ${text}`, tone: "strong" })),
      ...air,
      ...this.#titleRows(title, part).map((text): Row => ({ text: ` ${text}`, tone: "strong" })),
      ...air,
    ];
    for (const row of body) page.push({ text: row.text === "" ? "" : ` ${row.text}`, tone: row.tone });
    while (page.length < rows - foot.length - helps.length - air.length) page.push({ text: "", tone: "plain" });
    const first = page.length + 1;
    for (const row of foot) page.push({ text: row.text === "" ? "" : ` ${row.text}`.slice(0, columns), tone: row.tone });
    page.push(...air, ...helps.map((text): Row => ({ text: text === "" ? "" : ` ${text}`, tone: "plain" })));
    this.#paint(page, columns, rows);
    return first;
  }

  /** What is at risk, and next to it (on an upright phone below it) the key that ends it. In a line of typing the S is a letter like others. */
  #riskRows(status: Status, inner: number): string[] {
    const key = status.canStop && this.#stoppable ? "S stops everything" : "";
    const risk = status.risk ?? "";
    if (this.#upright) return [risk.slice(0, inner), key];
    const room = inner - key.length;
    return [`${risk.slice(0, Math.max(0, room - 1)).padEnd(room)}${key}`];
  }

  #paint(page: readonly Row[], columns: number, rows: number): void {
    // Nobody looks at a closed window, and writing to it is an error.
    if (this.#gone) return;
    let out = "";
    for (let index = 0; index < rows; index += 1) {
      const row = page[index] ?? { text: "", tone: "plain" as const };
      const text = row.text.replace(CONTROLS, "?").slice(0, columns);
      const drawn = styled(text, row.tone);
      if (this.#shown[index] === drawn) continue;
      this.#shown[index] = drawn;
      out += `${CSI}${index + 1};1H${CSI}0m${drawn}${CSI}K`;
    }
    this.#shown.length = rows;
    if (out !== "") this.#terminal.write(out);
  }
}

/** The window this program was started in, or null when a person cannot be sitting at it. */
export function ownTerminal(): TerminalPort | null {
  const input = process.stdin;
  const output = process.stdout;
  if (!input.isTTY || !output.isTTY) return null;
  try {
    const [from, to] = [fstatSync(input.fd), fstatSync(output.fd)];
    // Keys from one terminal and pages on another: somebody put this together, it is no window.
    if (!from.isCharacterDevice() || !to.isCharacterDevice() || from.rdev !== to.rdev) return null;
  } catch {
    return null;
  }
  return {
    get columns() { return output.columns || 0; },
    get rows() { return output.rows || 0; },
    write: (text) => void output.write(text),
    onData: (listener) => {
      const read = (chunk: Buffer) => listener(chunk);
      input.on("data", read);
      return () => void input.off("data", read);
    },
    onResize: (listener) => {
      output.on("resize", listener);
      return () => void output.off("resize", listener);
    },
    onGone: (listener) => {
      // These stay for good: a closed window reports itself more than once, and each unheard error would end the program in the middle of its work.
      for (const signal of ["SIGHUP", "SIGTERM"] as const) process.on(signal, listener);
      input.on("end", listener).on("error", listener);
      output.on("error", listener);
      return () => undefined;
    },
    open: () => {
      input.setRawMode(true);
      input.resume();
    },
    close: () => {
      try {
        input.setRawMode(false);
      } catch {
        // The window is already gone.
      }
      input.pause();
    },
  };
}
