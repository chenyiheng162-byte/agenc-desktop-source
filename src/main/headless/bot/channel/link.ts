/**
 * How two parts of the headless Market exchange lines on this computer: over a private Unix socket, or, where a program
 * may not open sockets, as files in a private folder. Both sides see the same thing: lines in order, and an end.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createLineReader } from "../../../../vendor/agenc-wallet/socket-client.js";
import { writeAll } from "../store/lines.js";

export interface Link {
  send(line: string): void;
  onLine(listener: (line: string) => void): void;
  /** However it ended. Called once per listener. */
  onEnd(listener: () => void): void;
  end(): void;
}

export const MAX_LINE = 1024 * 1024;

export function socketLink(socket: Socket): Link {
  const waiting: string[] = [];
  let listener: ((line: string) => void) | null = null;
  const read = createLineReader(line => { if (listener) listener(line); else waiting.push(line); }, () => socket.destroy());
  socket.on("data", read);
  socket.on("error", () => socket.destroy());
  return {
    send(line) { if (!socket.destroyed) socket.write(line + "\n"); },
    onLine(next) {
      listener = next;
      for (const line of waiting.splice(0)) next(line);
    },
    onEnd(done) { if (socket.destroyed) done(); else socket.once("close", done); },
    end() { socket.end(); setTimeout(() => socket.destroy(), 1_000).unref(); },
  };
}

/** Why a socket could not be used at all here, as opposed to nobody answering on it. */
export const SOCKETS_REFUSED = new Set(["EPERM", "EACCES", "EAFNOSUPPORT", "EPROTONOSUPPORT", "ENOSYS", "EOPNOTSUPP"]);

export function openSocket(path: string, limitMs = 3_000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const timer = setTimeout(() => socket.destroy(Object.assign(new Error("No answer."), { code: "ETIMEDOUT" })), limitMs);
    socket.once("connect", () => { clearTimeout(timer); socket.removeAllListeners("error"); resolve(socket); });
    socket.once("error", error => { clearTimeout(timer); reject(error); });
  });
}

const POLL_MS = 200;
const BEAT_MS = 5_000;
/** A side that wrote nothing for this long is gone. */
const GONE_MS = 25_000;

const bye = "bye";
const name = (n: number) => String(n).padStart(9, "0") + ".json";

function put(folder: string, file: string, body: string): void {
  const beside = join(folder, "." + file + "." + randomBytes(3).toString("hex"));
  const fd = openSync(beside, "wx", 0o600);
  try {
    // On a full disk an error, never half a message.
    try { writeAll(fd, body); } finally { closeSync(fd); }
    renameSync(beside, join(folder, file));
  } catch (error) { unlinkSync(beside); throw error; }
}

/** One side of a mailbox: reads the files in `from`, writes into `to`. */
export function folderLink(folder: string, from: string, to: string): Link {
  const inbox = join(folder, from), outbox = join(folder, to);
  const waiting: string[] = [];
  let listener: ((line: string) => void) | null = null;
  const finished: (() => void)[] = [];
  let ended = false;
  let next = 0, written = 0, heard = Date.now(), beat = 0;
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    for (const done of finished.splice(0)) done();
  };
  const look = () => {
    if (ended) return;
    try {
      const now = Date.now();
      if (now - beat >= BEAT_MS || now < beat) {
        beat = now;
        utimesSync(outbox, now / 1000, now / 1000);
      }
      for (; existsSync(join(inbox, name(next))); next++) {
        const file = join(inbox, name(next));
        const line = statSync(file).size <= MAX_LINE ? readFileSync(file, "utf8") : "";
        unlinkSync(file);
        heard = now;
        if (!line) return end();
        if (listener) listener(line); else waiting.push(line);
      }
      if (existsSync(join(inbox, bye))) return end();
      heard = Math.max(heard, Math.min(now, statSync(inbox).mtimeMs));
      if (now - heard > GONE_MS) end();
    } catch { end(); }
  };
  const timer = setInterval(look, POLL_MS);
  timer.unref();
  return {
    send(line) {
      if (ended) return;
      try { put(outbox, name(written), line); written++; } catch { end(); }
    },
    onLine(callback) {
      listener = callback;
      for (const line of waiting.splice(0)) callback(line);
    },
    onEnd(done) { if (ended) done(); else finished.push(done); },
    end() {
      if (ended) return;
      try { put(outbox, bye, ""); } catch { /* the folder is gone */ }
      end();
    },
  };
}

/** The side that asks. The other one finds the folder by looking. */
export function openMailbox(box: string): Link {
  const folder = join(box, `${process.pid}-${randomBytes(6).toString("hex")}`);
  // Under a name nobody looks at until both sides of it are there.
  const beside = join(box, "." + randomBytes(6).toString("hex"));
  mkdirSync(join(beside, "ask"), { recursive: true, mode: 0o700 });
  mkdirSync(join(beside, "answer"), { mode: 0o700 });
  renameSync(beside, folder);
  return folderLink(folder, "answer", "ask");
}

/** Looks for new mailboxes. Folders whose owner is gone are removed. */
export function watchMailboxes(box: string, accept: (link: Link) => void): () => void {
  const open = new Set<string>();
  const look = () => {
    let names: string[];
    try { names = readdirSync(box).filter(entry => !entry.startsWith(".") && !open.has(entry)); } catch { return; }
    for (const entry of names) {
      const folder = join(box, entry);
      open.add(entry);
      const link = folderLink(folder, "ask", "answer");
      // The other side may still read the last answer.
      link.onEnd(() => setTimeout(() => { rmSync(folder, { recursive: true, force: true }); open.delete(entry); }, 2_000).unref());
      accept(link);
    }
  };
  // What an earlier run left behind belongs to nobody now.
  for (const entry of existsSync(box) ? readdirSync(box) : []) {
    const made = statSync(join(box, entry, "ask"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (Date.now() - made > GONE_MS) rmSync(join(box, entry), { recursive: true, force: true });
  }
  const timer = setInterval(look, POLL_MS);
  return () => clearInterval(timer);
}
