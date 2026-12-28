/** A file of JSON lines that only grows. A line counts once it is flushed. Half a line at the end is a crash and is cut off. */
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, ftruncateSync, linkSync, openSync, readFileSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export function syncFolder(folder: string): void {
  const fd = openSync(folder, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** All of it, or an error. On a full disk one write can take a part and tell it only by its count. */
export function writeAll(fd: number, body: string | Uint8Array): void {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
}

/** The old file or the new one, never a half. A link in its place is replaced, not followed. */
export function writeWhole(file: string, body: string | Uint8Array, mode: "replace" | "create" = "replace"): void {
  const beside = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(mode === "create" ? 16 : 4).toString("hex")}`);
  const fd = openSync(beside, "wx", 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeAll(fd, body);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (mode === "create") {
      // Publish only fully flushed bytes. A second starter must never replace the first key.
      let keepTarget = false;
      try { linkSync(beside, file); }
      catch (error) {
        if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        // A relative link also creates exclusively and moves with the secret folder.
        // Make its target durable first. It must survive even a failed final flush.
        syncFolder(dirname(file));
        symlinkSync(basename(beside), file);
        keepTarget = true;
      }
      if (!keepTarget) unlinkSync(beside);
    } else renameSync(beside, file);
  } catch (error) { unlinkSync(beside); throw error; }
  syncFolder(dirname(file));
}

/** Only a private sibling with the exact name used by create above. Never follow a second link. */
export function readCreated(file: string): string | undefined {
  try { return readPrivate(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ELOOP") throw error;
    const target = readlinkSync(file), prefix = "." + basename(file) + ".";
    if (!target.startsWith(prefix) || !/^\d+\.[0-9a-f]{32}$/.test(target.slice(prefix.length))) throw error;
    const saved = readPrivate(join(dirname(file), target));
    if (saved === undefined) throw error;
    return saved;
  }
}

/** A private JSON file, or null when there is none. Damaged: an error, never an empty answer. */
export function readWhole<T>(file: string): T | null {
  const text = readPrivate(file);
  return text === undefined ? null : JSON.parse(text) as T;
}

/** The text of a file only this account can read. Undefined when there is none. */
export function readPrivate(file: string): string | undefined {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o077) || info.uid !== (process.getuid?.() ?? info.uid))
      throw new Error(`${file} is not private to this account. Fix its permissions first.`);
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

export class Lines<T> {
  readonly #file: string;
  #fd: number;

  private constructor(file: string, fd: number) {
    this.#file = file;
    this.#fd = fd;
  }

  static open<T>(file: string): { lines: Lines<T>; rows: T[] } {
    const fresh = !existsSync(file);
    const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
    fchmodSync(fd, 0o600);
    if (fresh) syncFolder(dirname(file));
    const body = readFileSync(file, "utf8");
    const whole = body.slice(0, body.lastIndexOf("\n") + 1);
    if (whole.length !== body.length) {
      ftruncateSync(fd, Buffer.byteLength(whole));
      fsyncSync(fd);
    }
    const rows = whole.split("\n").flatMap(line => {
      if (!line) return [];
      try { return [JSON.parse(line) as T]; } catch { throw new Error(`${file} is damaged.`); }
    });
    return { lines: new Lines<T>(file, fd), rows };
  }

  add(row: T): void {
    const { size } = fstatSync(this.#fd);
    try {
      writeAll(this.#fd, JSON.stringify(row) + "\n");
      fsyncSync(this.#fd);
    } catch (error) {
      // Half a line would swallow the next one.
      ftruncateSync(this.#fd, size);
      throw error;
    }
  }

  /** Keep only these. */
  rewrite(rows: readonly T[]): void {
    writeWhole(this.#file, rows.map(row => JSON.stringify(row) + "\n").join(""));
    closeSync(this.#fd);
    this.#fd = openSync(this.#file, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
  }

  close(): void { closeSync(this.#fd); }
}
