/**
 * One look at a display: how large it is, whether a window manager runs on it
 * and which windows are open. A few requests of the X protocol over the
 * display's own socket, so that no tool has to be installed. It reads only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export interface DisplayLook {
  /** Such as ":2". */
  readonly display: string;
  /** Pixels, or null when the display does not let this program look. */
  readonly size: { readonly width: number; readonly height: number } | null;
  readonly manager: string | null;
  readonly windows: readonly string[];
}

const LOOK_MS = 2_500;
const MAX_WINDOWS = 24;
const COOKIE = "MIT-MAGIC-COOKIE-1";
/** Predefined in the protocol. */
const WM_NAME = 39;

const padded = (length: number): number => (length + 3) & ~3;

/** The cookie for one display from the person's Xauthority file, or null. */
export function cookieFor(display: string, file = process.env.XAUTHORITY || join(homedir(), ".Xauthority")): Buffer | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    return null;
  }
  const number = display.slice(1);
  let at = 2;
  const part = (): Buffer => {
    const length = bytes.readUInt16BE(at);
    at += 2 + length;
    return bytes.subarray(at - length, at);
  };
  try {
    while (at < bytes.length) {
      part();
      const forNumber = part().toString("latin1");
      const name = part().toString("latin1");
      const data = part();
      at += 2;
      if (name === COOKIE && (forNumber === number || forNumber === "")) return Buffer.from(data);
    }
  } catch {
    // A file cut short ends the search.
  }
  return null;
}

/** Bytes as they come, read in pieces of a known length. */
class Reader {
  #held = Buffer.alloc(0);
  #want: { length: number; done: (bytes: Buffer) => void } | null = null;
  constructor(socket: Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.#held = Buffer.concat([this.#held, chunk]);
      this.#give();
    });
  }
  #give(): void {
    const want = this.#want;
    if (want === null || this.#held.length < want.length) return;
    this.#want = null;
    const bytes = this.#held.subarray(0, want.length);
    this.#held = this.#held.subarray(want.length);
    want.done(bytes);
  }
  take(length: number): Promise<Buffer> {
    return new Promise((done) => {
      this.#want = { length, done };
      this.#give();
    });
  }
}

async function talk(socket: Socket, cookie: Buffer | null): Promise<Omit<DisplayLook, "display">> {
  const reader = new Reader(socket);
  const name = Buffer.from(cookie === null ? "" : COOKIE, "latin1");
  const data = cookie ?? Buffer.alloc(0);
  const hello = Buffer.alloc(12 + padded(name.length) + padded(data.length));
  hello[0] = 0x6c; // numbers with the low byte first
  hello.writeUInt16LE(11, 2);
  hello.writeUInt16LE(name.length, 6);
  hello.writeUInt16LE(data.length, 8);
  name.copy(hello, 12);
  data.copy(hello, 12 + padded(name.length));
  socket.write(hello);
  const head = await reader.take(8);
  const setup = await reader.take(head.readUInt16LE(6) * 4);
  if (head[0] !== 1) return { size: null, manager: null, windows: [] };
  const screen = 32 + padded(setup.readUInt16LE(16)) + setup[21]! * 8;
  const root = setup.readUInt32LE(screen);
  const size = { width: setup.readUInt16LE(screen + 20), height: setup.readUInt16LE(screen + 22) };

  /** Send one request and take its answer. Null: the display refused it. */
  const ask = async (request: Buffer): Promise<Buffer | null> => {
    socket.write(request);
    for (;;) {
      const first = await reader.take(32);
      if (first[0] === 0) return null;
      if (first[0] !== 1) continue; // an event, although none was asked for
      return Buffer.concat([first, await reader.take(first.readUInt32LE(4) * 4)]);
    }
  };
  const atom = async (text: string): Promise<number> => {
    const request = Buffer.alloc(8 + padded(text.length));
    request[0] = 16;
    request[1] = 1; // only when somebody uses it
    request.writeUInt16LE(request.length / 4, 2);
    request.writeUInt16LE(text.length, 4);
    request.write(text, 8, "latin1");
    return (await ask(request))?.readUInt32LE(8) ?? 0;
  };
  const property = async (window: number, name: number): Promise<Buffer> => {
    if (name === 0) return Buffer.alloc(0);
    const request = Buffer.alloc(24);
    request[0] = 20;
    request.writeUInt16LE(6, 2);
    request.writeUInt32LE(window, 4);
    request.writeUInt32LE(name, 8);
    request.writeUInt32LE(1_024, 20);
    const answer = await ask(request);
    if (answer === null || answer[1] === 0) return Buffer.alloc(0);
    return answer.subarray(32, 32 + answer.readUInt32LE(16) * (answer[1]! / 8));
  };
  const numbers = (bytes: Buffer): number[] => Array.from({ length: Math.floor(bytes.length / 4) }, (_, index) => bytes.readUInt32LE(index * 4));
  const title = await atom("_NET_WM_NAME");
  const nameOf = async (window: number): Promise<string> =>
    ((await property(window, title)).toString("utf8") || (await property(window, WM_NAME)).toString("latin1")).trim();
  const [manager] = numbers(await property(root, await atom("_NET_SUPPORTING_WM_CHECK")));
  const windows: string[] = [];
  for (const window of numbers(await property(root, await atom("_NET_CLIENT_LIST"))).slice(0, MAX_WINDOWS)) {
    const text = await nameOf(window);
    if (text !== "") windows.push(text);
  }
  return { size, manager: manager === undefined ? null : await nameOf(manager) || "a window manager", windows };
}

/** Look at the display behind `socketPath`. Null: nobody answers there. */
export function lookAt(display: string, socketPath: string, cookie: Buffer | null = cookieFor(display)): Promise<DisplayLook | null> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let answered = false;
    const done = (look: Omit<DisplayLook, "display"> | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(look === null ? null : { display, ...look });
    };
    // Somebody took the connection and then fell silent: a display, but not one this can look into.
    const timer = setTimeout(() => done(answered ? { size: null, manager: null, windows: [] } : null), LOOK_MS);
    socket.once("error", () => done(null));
    socket.once("connect", () => {
      answered = true;
      talk(socket, cookie).then(done, () => done({ size: null, manager: null, windows: [] }));
    });
    socket.once("close", () => { if (answered) done({ size: null, manager: null, windows: [] }); });
  });
}

/** Every display of this computer, by its socket. `folder`: where the sockets are. */
export async function lookAround(folder: string): Promise<DisplayLook[]> {
  if (!existsSync(folder)) return [];
  const numbers = readdirSync(folder).flatMap((name) => /^X(\d{1,5})$/.exec(name)?.[1] ?? []).map(Number).sort((a, b) => a - b);
  const looks = await Promise.all(numbers.map((number) => lookAt(`:${number}`, join(folder, `X${number}`))));
  return looks.filter((look) => look !== null);
}
