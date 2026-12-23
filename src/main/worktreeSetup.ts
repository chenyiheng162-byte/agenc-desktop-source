/**
 * What a new worktree's setup script may run with. The script is the person's, but it starts other files of the
 * project (`npm ci` runs lines of package.json), and those may have changed since the person looked. So it runs by
 * itself only while the worktree holds what it held when they last let it run, and otherwise they are asked.
 *
 * The files themselves are compared. What git says of them does not count: whoever writes the project can write its .git.
 */
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";

/** Every path in a folder with a hash of what is there. */
export type FolderContents = ReadonlyMap<string, string>;

const MAX_FILES = 60_000;
const MAX_BYTES = 1024 ** 3;
const READ_WHOLE_BYTES = 1024 ** 2;
const AT_ONCE = 16;

/** All there is below `root` but its own .git, sorted by path. Null when that is too much to read. */
export async function folderContents(root: string): Promise<FolderContents | null> {
  const files: string[] = [];
  const folders = [""];
  for (let at = 0; at < folders.length; at += 1) {
    for (const entry of await fs.readdir(path.join(root, folders[at]!), { withFileTypes: true })) {
      const file = folders[at] === "" ? entry.name : `${folders[at]}/${entry.name}`;
      if (file === ".git") continue;
      (entry.isDirectory() ? folders : files).push(file);
    }
    if (files.length + folders.length > MAX_FILES) return null;
  }
  files.sort();
  let bytes = 0;
  async function hashOf(file: string): Promise<string> {
    const full = path.join(root, file);
    const stat = await fs.lstat(full);
    const hash = createHash("sha256");
    // A link is what it names, never what is there.
    if (stat.isSymbolicLink()) hash.update(`link\0${await fs.readlink(full)}`);
    else if (!stat.isFile()) hash.update("other");
    else {
      bytes += stat.size;
      if (bytes > MAX_BYTES) return "";
      hash.update((stat.mode & 0o111) === 0 ? "file\0" : "program\0");
      if (stat.size <= READ_WHOLE_BYTES) hash.update(await fs.readFile(full));
      else for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer);
    }
    return hash.digest("base64url");
  }
  const hashes: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < files.length && bytes <= MAX_BYTES) { const at = next++; hashes[at] = await hashOf(files[at]!); }
  }));
  return bytes > MAX_BYTES ? null : new Map(files.map((file, at) => [file, hashes[at]!]));
}

/** One value for all of it. */
export function contentsId(contents: FolderContents): string {
  return createHash("sha256").update(JSON.stringify([...contents])).digest("hex");
}

/** The files that are new, gone or different, sorted. */
export function changedPaths(before: FolderContents, now: FolderContents): string[] {
  return [...new Set([...before.keys(), ...now.keys()])].filter(file => before.get(file) !== now.get(file)).sort();
}

export interface WorktreeSetupQuestion {
  /** The script's path in the project. */
  readonly script: string;
  /** What changed since the person last let it run. Null: it has not run here yet, or there is too much to compare. */
  readonly changed: readonly string[] | null;
}

const NAMED = 6;

/** A path from the project in one line of a dialog: nothing in it can look like words of the app. */
function shown(file: string): string {
  const plain = file.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "?");
  return plain.length > 80 ? `${plain.slice(0, 40)}…${plain.slice(-39)}` : plain;
}

/** The question before the script runs, and its two answers in order. */
export function worktreeSetupQuestion({ script, changed }: WorktreeSetupQuestion): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  // The script itself first.
  const named = changed === null ? [] : [...changed].sort((a, b) => Number(b === script) - Number(a === script)).slice(0, NAMED).map(shown);
  const more = (changed?.length ?? 0) - named.length;
  const changes = changed === null ? "" : `${changed.length === 1 ? "1 file" : `${changed.length.toLocaleString("en-US")} files`} changed since you last let it run: ${named.join(", ")}${more > 0 ? ` and ${more.toLocaleString("en-US")} more` : ""}.\n\n`;
  return {
    message: `Run ${shown(script)} in the new worktree?`,
    detail: `${changes}It can start any file of the project, and nothing limits what that does on this computer.`,
    buttons: ["Run it", "Start without it"],
    defaultId: 1,
    cancelId: 1,
  };
}
