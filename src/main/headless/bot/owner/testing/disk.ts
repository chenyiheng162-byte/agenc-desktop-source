/**
 * For tests only: a disk that loses its power. Every change that the code under test makes is done for real and written
 * down. `states` then gives what can be on the disk when the power goes between any two of them:
 *
 * - all that was written until then, or
 * - only what was flushed: a file has the words it had at its last fsync (none before the first), and names (made, moved,
 *   deleted) are there in the order in which they were made, up to the last one that a flushed folder saw.
 *
 *   vi.mock("node:fs", async (original) => recorded(await original()));
 */
import type * as fs from "node:fs";
import { dirname, join, relative } from "node:path";

type Change =
  | { readonly kind: "folder" | "gone"; readonly path: string }
  | { readonly kind: "file"; readonly path: string; readonly id: number }
  | { readonly kind: "move"; readonly path: string; readonly to: string }
  | { readonly kind: "words"; readonly id: number; readonly text: Buffer }
  | { readonly kind: "flush"; readonly id: number }
  | { readonly kind: "flushFolder"; readonly path: string };

interface Recording { readonly root: string; readonly changes: Change[]; readonly open: Map<number, number | string>; files: number }
let now: Recording | null = null;

const under = (path: unknown): string | null => {
  if (now === null || typeof path !== "string") return null;
  const inside = relative(now.root, path);
  return inside.startsWith("..") ? null : inside;
};
const note = (change: Change): void => void now?.changes.push(change);

/** `node:fs` that writes down what happens below the folder of the recording that runs. A flush is only written down: it takes long. */
export function recorded(real: typeof fs): typeof fs {
  const gone = (path: string): void => {
    if (real.lstatSync(path).isDirectory()) for (const name of real.readdirSync(path)) gone(join(path, name));
    note({ kind: "gone", path: under(path)! });
  };
  const made: Partial<typeof fs> = {
    openSync: ((path: string, flags?: fs.OpenMode, mode?: fs.Mode) => {
      const inside = under(path);
      const fresh = inside !== null && !real.existsSync(path);
      const fd = real.openSync(path, flags as never, mode);
      if (inside === null) return fd;
      if (fresh) note({ kind: "file", path: inside, id: now!.files += 1 });
      now!.open.set(fd, fresh ? now!.files : inside);
      return fd;
    }) as typeof fs.openSync,
    writeSync: ((fd: number, text: string | Uint8Array) => {
      const id = now?.open.get(fd);
      if (typeof id === "number") note({ kind: "words", id, text: Buffer.from(text as string) });
      else if (id !== undefined) throw new Error(`This disk does not know writing into a file that was there: ${id}`);
      return real.writeSync(fd, text as string);
    }) as typeof fs.writeSync,
    fsyncSync: (fd) => {
      const id = now?.open.get(fd);
      if (id === undefined) return real.fsyncSync(fd);
      if (typeof id === "number") note({ kind: "flush", id });
      else note(real.fstatSync(fd).isDirectory() ? { kind: "flushFolder", path: id } : { kind: "flush", id: idOf(id) });
    },
    closeSync: (fd) => {
      now?.open.delete(fd);
      real.closeSync(fd);
    },
    mkdirSync: ((path: string, options?: fs.MakeDirectoryOptions) => {
      const inside = under(path);
      const fresh: string[] = [];
      if (inside !== null) for (let at = path; !real.existsSync(at); at = dirname(at)) fresh.unshift(at);
      const answer = real.mkdirSync(path, options);
      for (const folder of fresh) note({ kind: "folder", path: under(folder)! });
      return answer;
    }) as typeof fs.mkdirSync,
    linkSync: (from, to) => {
      real.linkSync(from, to);
      // Two directory entries, one already flushed file. A power cut can
      // leave both names until the temporary one has been unlinked.
      if (under(from) !== null) note({ kind: "file", path: under(to)!, id: idOf(under(from)!) });
    },
    renameSync: (from, to) => {
      real.renameSync(from, to);
      if (under(from) !== null) note({ kind: "move", path: under(from)!, to: under(to)! });
    },
    unlinkSync: (path) => {
      if (under(path) !== null) gone(path as string);
      real.unlinkSync(path);
    },
    rmdirSync: ((path: string) => {
      real.rmdirSync(path);
      if (under(path) !== null) note({ kind: "gone", path: under(path)! });
    }) as typeof fs.rmdirSync,
    rmSync: (path, options) => {
      if (under(path) !== null && real.existsSync(path)) gone(path as string);
      real.rmSync(path, options);
    },
    writeFileSync: ((path: string, text: string) => {
      if (under(path) === null) return real.writeFileSync(path, text);
      const fd = made.openSync!(path, "wx", 0o600);
      made.writeSync!(fd, text);
      made.closeSync!(fd);
    }) as typeof fs.writeFileSync,
  };
  return { ...real, ...made, default: { ...real, ...made } } as unknown as typeof fs;
}

/** Which file a path is now, by what was written down. */
function idOf(path: string): number {
  const found = replay(now!.changes).get(path);
  if (typeof found !== "number") throw new Error(`This disk does not know the file ${path}`);
  return found;
}

/** Names on the disk: a folder is null, a file its number. */
type Names = Map<string, number | null>;
function replay(changes: readonly Change[]): Names {
  const names: Names = new Map();
  for (const change of changes) {
    if (change.kind === "folder") names.set(change.path, null);
    else if (change.kind === "file") names.set(change.path, change.id);
    else if (change.kind === "gone") names.delete(change.path);
    else if (change.kind === "move") {
      for (const [name, id] of [...names]) {
        if (name !== change.path && !name.startsWith(`${change.path}/`)) continue;
        names.delete(name);
        names.set(change.to + name.slice(change.path.length), id);
      }
    }
  }
  return names;
}

const parent = (path: string): string => dirname(path) === "." ? "" : dirname(path);

/** What is on the disk: a folder is null, a file its words. */
export type Contents = ReadonlyMap<string, Buffer | null>;

/** Do `work` in `root` (absolute, empty or as an earlier recording left it) and give every change it made. */
export function record(root: string, work: () => void, before: readonly Change[] = []): readonly Change[] {
  now = { root, changes: [...before], open: new Map(), files: before.reduce((most, change) => "id" in change ? Math.max(most, change.id) : most, 0) };
  try {
    work();
    return now.changes;
  } finally {
    now = null;
  }
}

/** As if all of this stood on the disk for a long time. */
export function settled(changes: readonly Change[]): readonly Change[] {
  const names = replay(changes);
  const words = textOf(changes, changes.length, false);
  const written = new Set<number>();
  function contents(id: number): Change[] {
    if (written.has(id)) return [];
    written.add(id);
    return [{ kind: "words", id, text: words.get(id) ?? Buffer.alloc(0) }, { kind: "flush", id }];
  }
  return [...[...names].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([path, id]): Change[] => id === null ? [{ kind: "folder", path }]
    : [{ kind: "file", path, id }, ...contents(id)]),
  ...["", ...[...names].filter(([, id]) => id === null).map(([path]) => path)].map((path): Change => ({ kind: "flushFolder", path }))];
}

function textOf(changes: readonly Change[], cut: number, flushed: boolean): Map<number, Buffer> {
  const written = new Map<number, Buffer>();
  const kept = new Map<number, Buffer>();
  for (const change of changes.slice(0, cut)) {
    if (change.kind === "words") written.set(change.id, Buffer.concat([written.get(change.id) ?? Buffer.alloc(0), change.text]));
    if (change.kind === "flush") kept.set(change.id, written.get(change.id) ?? Buffer.alloc(0));
  }
  return flushed ? kept : written;
}

/** How many of the first `cut` changes of names are on the disk for sure. */
function sure(changes: readonly Change[], cut: number): number {
  for (let at = cut - 1; at >= 0; at -= 1) {
    const flush = changes[at]!;
    if (flush.kind !== "flushFolder") continue;
    for (let earlier = at - 1; earlier >= 0; earlier -= 1) {
      const change = changes[earlier]!;
      if ((change.kind === "folder" || change.kind === "file" || change.kind === "gone") && parent(change.path) === flush.path) return Math.max(earlier + 1, sure(changes, at));
      if (change.kind === "move" && (parent(change.path) === flush.path || parent(change.to) === flush.path)) return Math.max(earlier + 1, sure(changes, at));
    }
  }
  return 0;
}

export interface State {
  /** After how many changes the power went, for the words of a failed test. */
  readonly at: number;
  readonly flushedOnly: boolean;
  readonly contents: Contents;
}

/** Every state of the disk after a power cut from change number `from` on. The last ones are those after the work was done. */
export function* states(changes: readonly Change[], from = 0): Generator<State> {
  const seen = new Set<string>();
  for (let cut = from; cut <= changes.length; cut += 1) {
    for (const [names, flushedOnly] of [[cut, false], [cut, true], [sure(changes, cut), true]] as const) {
      const words = textOf(changes, cut, flushedOnly);
      const contents = new Map([...replay(changes.slice(0, names))].map(([path, id]) => [path, id === null ? null : words.get(id) ?? Buffer.alloc(0)] as const));
      const key = JSON.stringify([cut === changes.length, ...[...contents].map(([path, text]) => [path, text?.toString("base64") ?? null])]);
      if (seen.has(key)) continue;
      seen.add(key);
      yield { at: cut, flushedOnly, contents };
    }
  }
}

/** Put such a state into an empty folder. */
export function lay(real: Pick<typeof fs, "mkdirSync" | "writeFileSync">, root: string, contents: Contents): void {
  for (const [path, text] of [...contents].sort(([a], [b]) => a < b ? -1 : 1)) {
    if (text === null) real.mkdirSync(join(root, path), { recursive: true, mode: 0o700 });
    else real.writeFileSync(join(root, path), text, { mode: 0o600 });
  }
}

/** The changes that lead to such a state, so that it can be cut off once more. */
export function changesTo(contents: Contents): readonly Change[] {
  let id = 0;
  return settled([...contents].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([path, text]): Change[] => text === null ? [{ kind: "folder", path }]
    : [{ kind: "file", path, id: id += 1 }, { kind: "words", id, text }]));
}
