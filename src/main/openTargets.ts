/**
 * What the window may hand to another program. The window only names a place. Opening it is decided here, by what is really
 * there: the system runs a program, a script or an app when it "opens" one, so only pages, notes and folders are opened.
 */
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The real path of an existing regular file, links followed, when its own name and its real one both match; else null. */
async function regularFile(path: string, name: RegExp): Promise<string | null> {
  if (path.length > 4096 || path.includes("\0") || !isAbsolute(path) || !name.test(path)) return null;
  try {
    const file = await realpath(path);
    return name.test(file) && (await stat(file)).isFile() ? file : null;
  } catch { return null; }
}

/** The page on this computer a link card names, by its path or its file address. */
export async function localPage(target: unknown): Promise<string | null> {
  if (typeof target !== "string") return null;
  let path: string;
  try { path = /^file:/i.test(target) ? fileURLToPath(target) : target; } catch { return null; }
  return regularFile(path, /\.x?html?$/i);
}

/** A skill's own Markdown file. */
export const markdownFile = (path: string): Promise<string | null> => regularFile(path, /\.md$/i);

/** macOS starts or installs these folders instead of showing what is in them. */
const isBundle = (folder: string): boolean =>
  process.platform === "darwin" && (/\.app$/i.test(folder) || existsSync(join(folder, "Contents", "Info.plist")));

/** Show a place in the file manager: a folder opens there, anything else is only shown in the folder that holds it. */
export async function showPlace(path: unknown, shell: {
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
}): Promise<void> {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw new Error("Choose an absolute path");
  const place = await realpath(path);
  if (!(await stat(place)).isDirectory() || isBundle(place)) { shell.showItemInFolder(place); return; }
  const error = await shell.openPath(place);
  if (error) throw new Error(error);
}
