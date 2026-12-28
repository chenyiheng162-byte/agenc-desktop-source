/** For tests only: a person at a terminal. Reads the screen as it stands there, types, taps, resizes the window and closes it. */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { buildSync } from "esbuild";
import type { ToolAnswer } from "../../contract.js";
import { protocolDir } from "../../testing/build.js";
import type { TerminalPort } from "../pages.js";

const here = resolve("src/main/headless/bot/owner/testing");

/**
 * The genuine wallet service with the owner's lock and the limits: the one named, the one this checkout carries, or the
 * built agenc-protocol checkout beside it. Tests that need it are skipped without it.
 */
export const walletService = [process.env.AGENC_WALLET_SERVICE, resolve("vendor/agenc-wallet-service.mjs"), join(protocolDir, "packages/agenc-wallet/dist/cli.js")]
  .find((file) => file !== undefined && existsSync(file) && hasAll(file)) ?? null;

function hasAll(file: string): boolean {
  // A build in parts names them in a part of its own.
  const parts = file.endsWith("cli.js") ? spawnSync("grep", ["-rlE", "standing-limits-v1", join(file, "..")], { encoding: "utf8" }).stdout : readFileSync(file, "utf8");
  return file.endsWith("cli.js") ? parts !== "" : parts.includes("owner-guard-v1") && parts.includes("standing-limits-v1");
}

/** Bundle the program and the wallet service, once per test file, into `folder`. Nothing of the service leaves this computer. */
export function buildPrograms(folder: string): { readonly program: string; readonly service: string } {
  const banner = 'import { createRequire as nodeRequire } from "node:module"; const require = nodeRequire(import.meta.url);';
  const bundle = (entry: string, out: string, first = "") => buildSync({
    entryPoints: [entry], outfile: join(folder, out), bundle: true, platform: "node", format: "esm", target: "node22", external: ["litesvm"],
    banner: { js: first + banner }, logLevel: "error", logOverride: { "ignored-bare-import": "silent" },
  });
  copyFileSync(join(here, "localOnly.cjs"), join(folder, "localOnly.cjs"));
  copyFileSync(join(here, "terminal.py"), join(folder, "terminal.py"));
  bundle(resolve("src/main/headless/bot/main.ts"), "agenc-market.mjs");
  const guard = `import ${JSON.stringify(join(folder, "localOnly.cjs"))};\n`;
  if (walletService?.endsWith("cli.js")) bundle(walletService, "service.mjs", guard);
  else if (walletService !== null) writeFileSync(join(folder, "service.mjs"), guard + readFileSync(walletService, "utf8").replace(/^#!.*\n/, ""));
  return { program: join(folder, "agenc-market.mjs"), service: join(folder, "service.mjs") };
}

/** A computer of its own for one test: a home, and a Solana connection that nobody answers. */
export class Computer {
  readonly home: string;
  readonly env: Record<string, string>;
  constructor(readonly folder: string, readonly programs: ReturnType<typeof buildPrograms>) {
    this.home = join(mkdtempSync(join(folder, "c-")), ".agenc-market");
    this.env = { AGENC_MARKET_HOME: this.home, AGENC_MARKET_SERVICE: programs.service, AGENC_MARKET_X11: join(this.home, "..", "x11"), AGENC_MARKET_WORKSPACE: join(this.home, "..", "workspace"),
      // Long homes put sockets and owner notes under tmpdir(). The child and the test must look in the same place.
      HOME: join(this.home, ".."), TMPDIR: tmpdir() };
    mkdirSync(join(this.home, "secret"), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.home, "secret", "connection.json"), JSON.stringify({ url: "http://127.0.0.1:9" }), { mode: 0o600 });
  }

  /** The folder that outlasts the computer, on the ones that have it. */
  get workspace(): string { return this.env.AGENC_MARKET_WORKSPACE!; }

  /** Sit down in front of it. */
  person(args: readonly string[] = ["--here"], size: { columns?: number; rows?: number } = {}): Person {
    return new Person(this.folder, [process.execPath, this.programs.program, "owner", ...args], { ...size, env: this.env });
  }

  /** Run a command as the bot would, without a terminal. */
  run(...args: string[]): Promise<{ readonly status: number | null; readonly out: string }> {
    const child = spawn(process.execPath, [this.programs.program, ...args], { env: { PATH: process.env.PATH, ...nodeOptions, ...this.env }, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
    let out = "";
    child.stdout.on("data", (text) => { out += String(text); });
    child.stderr.on("data", (text) => { out += String(text); });
    return new Promise((done) => child.once("close", (status) => done({ status, out: out.trimEnd() })));
  }

  /** End what goes on in the background. */
  async stop(): Promise<void> {
    await this.run("stop");
  }

  /** The connector as a chat starts it, and one call of a tool through it. `chat`: the conversation it belongs to, as the chat app names it. */
  async tool(name: string, args: Record<string, unknown> = {}, chat?: string): Promise<ToolAnswer & { data: Record<string, any> }> {
    const child = spawn(process.execPath, [this.programs.program], { env: { PATH: process.env.PATH, ...nodeOptions, ...this.env }, stdio: ["pipe", "pipe", "inherit"] });
    const answers = new Map<number, (value: any) => void>();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line) as { id?: number; result?: unknown };
      if (message.id !== undefined) answers.get(message.id)?.(message.result);
    });
    const send = (id: number, method: string, params: object) => new Promise<any>((done, failed) => {
      answers.set(id, done);
      child.once("exit", () => failed(new Error("The connector ended.")));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    try {
      await send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      return (await send(2, "tools/call", { name, arguments: args, ...(chat && { _meta: { "gen_ai.conversation.id": chat } }) })).structuredContent;
    } finally {
      child.stdin.end();
    }
  }
}
const nodeOptions = process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {};

/** Just enough of a terminal to know what is on it. */
class Glass {
  title = "";
  #rows: string[][] = [];
  #marks: string[][] = [];
  #x = 0;
  #y = 0;
  #style = "";
  #held = "";
  /** What a program with pages of its own covers, and leaves as it was. */
  #below: { rows: string[][]; marks: string[][]; x: number; y: number } | null = null;
  constructor(public columns: number, public rows: number) { this.clear(); }
  clear(): void {
    this.#rows = Array.from({ length: this.rows }, () => Array<string>(this.columns).fill(" "));
    this.#marks = Array.from({ length: this.rows }, () => Array<string>(this.columns).fill(""));
  }
  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.clear();
  }
  write(text: string): void {
    let rest = this.#held + text;
    this.#held = "";
    while (rest.length > 0) {
      const title = /^\x1b\]2;([^\x07]*)\x07/.exec(rest);
      if (title) {
        this.title = title[1]!;
        rest = rest.slice(title[0].length);
        continue;
      }
      const code = /^\x1b\[([?\d;]*)([A-Za-z])/.exec(rest);
      if (code) {
        rest = rest.slice(code[0].length);
        const [first, second] = code[1]!.split(";").map(Number);
        if (code[2] === "H") { this.#y = (first || 1) - 1; this.#x = (second || 1) - 1; }
        else if (code[2] === "K") for (let x = this.#x; x < this.columns; x += 1) this.#put(x, " ");
        else if (code[2] === "J") this.clear();
        else if (code[0] === "\x1b[?1049h") {
          this.#below = { rows: this.#rows, marks: this.#marks, x: this.#x, y: this.#y };
          this.clear();
        } else if (code[0] === "\x1b[?1049l" && this.#below) {
          [this.#rows, this.#marks, this.#x, this.#y] = [this.#below.rows, this.#below.marks, this.#below.x, this.#below.y];
          this.#below = null;
        }
        else if (code[2] === "m") this.#style = code[1] === "0" ? "" : code[1]!;
        continue;
      }
      if (rest[0] === "\x1b") { this.#held = rest; return; }
      if (rest[0] === "\n") this.#y += 1;
      else if (rest[0] === "\r") this.#x = 0;
      else this.#put(this.#x++, rest[0]!);
      rest = rest.slice(1);
    }
  }
  #put(x: number, letter: string): void {
    if (!this.#rows[this.#y] || x >= this.columns) return;
    this.#rows[this.#y]![x] = letter;
    this.#marks[this.#y]![x] = this.#style;
  }
  lines(): string[] { return this.#rows.map((row) => row.join("").trimEnd()); }
  /** Rows in bold letters. */
  strong(): string[] {
    return this.#rows.flatMap((row, y) => row.some((letter, x) => letter !== " " && this.#marks[y]![x] === "1") ? [row.join("").trim()] : []);
  }
  /** The marked option: bold and reversed. */
  picked(): string | null {
    const y = this.#marks.findIndex((row) => row.includes("1;7"));
    return y === -1 ? null : this.#rows[y]!.filter((_, x) => this.#marks[y]![x] === "1;7").join("").trim();
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Somebody in front of a terminal: reads what stands there, types, taps. */
abstract class Sitter {
  readonly glass: Glass;
  /** All that the program ever wrote. */
  raw = "";
  /** The program is over: nothing new will appear. */
  protected over = false;
  constructor(columns: number, rows: number) { this.glass = new Glass(columns, rows); }

  abstract send(bytes: string): void;

  get text(): string { return this.glass.lines().join("\n"); }

  /** Folded lines read as one, so a test can look for a sentence. */
  get prose(): string { return this.text.replace(/\s+/g, " "); }

  /** Wait until the words are on the screen. */
  async see(words: string | RegExp, ms = 20_000): Promise<void> {
    const there = () => typeof words === "string" ? this.prose.includes(words) : words.test(this.prose);
    for (const until = Date.now() + ms; !there();) {
      if (Date.now() > until || this.over) throw new Error(`Not on the screen: ${words}\n${this.text}\n${this.over ? "The program ended." : ""}`);
      await wait(5);
    }
  }

  /** One key after the other, like fingers do. */
  async type(text: string, msPerKey = 1): Promise<void> {
    for (const letter of text) {
      this.send(letter);
      await wait(msPerKey);
    }
  }

  async enter(text = "", msPerKey = 1): Promise<void> {
    await this.type(text, msPerKey);
    this.send("\r");
  }

  /** The program ignores keys for a moment after a page appears. A person needs longer than that to read. */
  async choose(key: string): Promise<void> {
    await wait(450);
    this.send(key);
  }

  async tap(words: string): Promise<void> {
    await wait(450);
    const y = this.glass.lines().findIndex((line) => line.includes(words)) + 1;
    if (y === 0) throw new Error(`Nothing to tap: ${words}\n${this.text}`);
    const x = this.glass.lines()[y - 1]!.indexOf(words) + 2;
    this.send(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
  }
}

/** A person at a terminal of its own, with a program running in it. terminal.py has the terminal. */
export class Watcher extends Sitter {
  exit: number | null = null;
  /** The program in the terminal. */
  pid = 0;
  /** The program ended. Its window can still stand there. */
  readonly closed: Promise<number>;
  #done!: (exit: number) => void;
  readonly #letters = new StringDecoder("utf8");

  constructor(columns: number, rows: number, private readonly order: (value: unknown) => void) {
    super(columns, rows);
    this.closed = new Promise((done) => { this.#done = done; });
  }

  heard(message: { data?: string; exit?: number; program?: number }): void {
    if (message.program !== undefined) this.pid = message.program;
    if (message.data !== undefined) {
      const text = this.#letters.write(Buffer.from(message.data, "base64"));
      this.raw += text;
      this.glass.write(text);
    }
    if (message.exit !== undefined) this.ended(message.exit);
  }

  ended(exit: number): void {
    if (this.over) return;
    this.exit = exit;
    this.over = true;
    this.#done(exit);
  }

  send(bytes: string): void { this.order({ write: Buffer.from(bytes, "latin1").toString("base64") }); }

  resize(columns: number, rows: number): void {
    this.glass.resize(columns, rows);
    this.order({ resize: [columns, rows] });
  }

  /** The window is closed, as when the connection to the computer is lost for good. */
  hangUp(): Promise<number> {
    this.order({ hangup: true });
    return this.closed;
  }

  /** The power goes: nothing more of the program runs. */
  kill(): Promise<number> {
    this.order({ kill: 9 });
    return this.closed;
  }

  /** The computer sleeps (true) or is awake again. */
  freeze(asleep: boolean): void { this.order({ kill: asleep ? constants.signals.SIGSTOP : constants.signals.SIGCONT }); }

  /** The window stays when its program ends. */
  hold(): void { this.order({ hold: true }); }
}

/** At a terminal that the test opened. */
export class Person extends Watcher {
  constructor(folder: string, argv: readonly string[], options: { columns?: number; rows?: number; env?: Record<string, string> } = {}) {
    const { columns = 70, rows = 24 } = options;
    const child = spawn("python3", [join(folder, "terminal.py"), String(columns), String(rows), ...argv],
      { stdio: ["pipe", "pipe", "inherit"], env: { PATH: process.env.PATH, HOME: folder, TERM: "xterm-256color", LANG: "C", ...nodeOptions, ...options.env } });
    super(columns, rows, (value) => void child.stdin.write(`${JSON.stringify(value)}\n`));
    createInterface({ input: child.stdout }).on("line", (line) => this.heard(JSON.parse(line)));
    child.stdin.on("error", () => undefined);
  }
}

/** A person at pages that run inside the test. */
export class Seat extends Sitter {
  readonly port: TerminalPort;
  #data: ((chunk: Uint8Array) => void) | null = null;
  #resize: (() => void) | null = null;
  #gone: (() => void) | null = null;

  constructor(columns = 70, rows = 24) {
    super(columns, rows);
    const { glass } = this;
    this.port = {
      get columns() { return glass.columns; },
      get rows() { return glass.rows; },
      write: (text) => { this.raw += text; glass.write(text); },
      onData: (listener) => { this.#data = listener; return () => { this.#data = null; }; },
      onResize: (listener) => { this.#resize = listener; return () => { this.#resize = null; }; },
      onGone: (listener) => { this.#gone = listener; return () => { this.#gone = null; }; },
      open: () => undefined, close: () => { this.over = true; },
    };
  }

  send(bytes: string): void { this.#data?.(Buffer.from(bytes, "latin1")); }

  resize(columns: number, rows: number): void {
    this.glass.resize(columns, rows);
    this.#resize?.();
  }

  hangUp(): void { this.#gone?.(); }
}
