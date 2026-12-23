/**
 * For tests only: a computer's displays, with sockets of their own in a folder of the test, and the windows on them. A
 * display answers what x11.ts asks. A window is terminal.py under the name xfce4-terminal, which says here what it was
 * started with. Nothing of this touches a display of the computer the tests run on.
 */
import { chmodSync, copyFileSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { answerAsDisplay, type DisplaySetting } from "./display.mjs";
import { Watcher } from "./person.js";

/** `others`: windows of other programs. */
export type RoomDisplay = Omit<DisplaySetting, "windows"> & { readonly others?: readonly string[] };

export class RoomWindow extends Watcher {
  constructor(columns: number, rows: number, order: (value: unknown) => void, readonly display: string, readonly args: readonly string[], readonly terminal: number) {
    super(columns, rows, order);
    this.glass.title = args.find((arg) => arg.startsWith("--title="))?.slice(8) ?? "";
  }
}

export class Room {
  /** Every window that was ever opened, the first one first. */
  readonly opened: RoomWindow[] = [];
  readonly #servers: Server[] = [];
  readonly #sockets = new Set<Socket>();
  readonly #displays = new Map<string, RoomDisplay>();
  /** Environment for the program: these displays, and the terminal program that opens windows on them. */
  readonly env: Record<string, string>;

  /** `script`: terminal.py. `folder`: short, it holds sockets. */
  constructor(readonly folder: string, script: string) {
    mkdirSync(join(folder, "x"), { recursive: true });
    mkdirSync(join(folder, "bin"));
    copyFileSync(script, join(folder, "bin", "xfce4-terminal"));
    chmodSync(join(folder, "bin", "xfce4-terminal"), 0o755);
    this.env = { AGENC_MARKET_X11: join(folder, "x"), AGENC_TEST_ROOM: join(folder, "room"), PATH: `${join(folder, "bin")}:${process.env.PATH}`, XAUTHORITY: join(folder, "Xauthority") };
    this.#listen(join(folder, "room"), (socket) => this.#window(socket));
  }

  /** Windows that stand there now. */
  get open(): RoomWindow[] { return this.opened.filter((window) => this.#standing.has(window)); }
  readonly #standing = new Set<RoomWindow>();

  #listen(path: string, take: (socket: Socket) => void): void {
    const server = createServer((socket) => {
      this.#sockets.add(socket);
      socket.on("error", () => undefined).once("close", () => this.#sockets.delete(socket));
      take(socket);
    });
    server.listen(path);
    this.#servers.push(server);
  }

  #window(socket: Socket): void {
    let window: RoomWindow | null = null;
    createInterface({ input: socket }).on("line", (line) => {
      const message = JSON.parse(line) as { window?: string[]; display: string; pid: number } & Parameters<RoomWindow["heard"]>[0];
      if (message.window === undefined) return void window!.heard(message);
      const given = message.window.find((arg) => arg.startsWith("--display="))?.slice(10) ?? message.display;
      const [columns, rows] = this.#cells(given, message.window);
      window = new RoomWindow(columns, rows, (value) => void socket.write(`${JSON.stringify(value)}\n`), given, message.window, message.pid);
      this.opened.push(window);
      this.#standing.add(window);
      socket.write(`${JSON.stringify({ size: [columns, rows] })}\n`);
    });
    socket.once("close", () => {
      if (window === null) return;
      this.#standing.delete(window);
      window.ended(-1);
    });
  }

  /** A maximized window: as many letters as fit on its display. */
  #cells(display: string, args: readonly string[]): [number, number] {
    const [width, height] = this.#displays.get(display)?.size ?? [1280, 800];
    const points = Number(/ (\d+)$/.exec(args.find((arg) => arg.startsWith("--font=")) ?? " 12")![1]);
    return [Math.floor(width / Math.ceil(points * 0.8)), Math.floor((height - 30) / Math.ceil(points * 1.6))];
  }

  /** Switch a display on. */
  display(number: number, { others = [], ...setting }: RoomDisplay = {}): void {
    const display = `:${number}`;
    this.#displays.set(display, setting);
    const windows = () => [...others, ...this.open.filter((window) => window.display === display).map((window) => window.glass.title)];
    this.#listen(join(this.folder, "x", `X${number}`), (socket) => answerAsDisplay(socket, { ...setting, windows }));
  }

  async close(): Promise<void> {
    for (const window of this.open) void window.kill();
    for (const socket of this.#sockets) socket.destroy();
    await Promise.all(this.#servers.map((server) => new Promise((done) => server.close(done))));
    rmSync(this.folder, { recursive: true, force: true });
  }
}
