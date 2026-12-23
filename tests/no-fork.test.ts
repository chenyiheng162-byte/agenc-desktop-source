// The installed app's RunAsNode fuse is off (scripts/electron-fuses.mjs), and Electron then refuses child_process.fork in
// the main process, whatever program it names. A run from the source has the fuse on and never shows it.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
  const path = join(folder, entry.name);
  return entry.isDirectory() ? files(path) : /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(path) && !/\.test\.|\.d\.[mc]?ts$/.test(path) ? [path] : [];
});

/** Whether a file takes `fork` from child_process, by its name or through the whole module. */
function forks(text: string): boolean {
  if (!/child_process/.test(text) || !/\bfork\b/.test(text)) return false;
  let found = false;
  const look = (node: ts.Node): void => {
    if ((ts.isImportSpecifier(node) || ts.isBindingElement(node)) && (node.propertyName ?? node.name).getText() === "fork") found = true;
    if (ts.isPropertyAccessExpression(node) && node.name.text === "fork") found = true;
    ts.forEachChild(node, look);
  };
  look(ts.createSourceFile("file.ts", text, ts.ScriptTarget.Latest, true));
  return found;
}

it("nothing in the app forks", () => {
  expect(files(join(root, "src")).filter((path) => forks(readFileSync(path, "utf8"))).map((path) => relative(root, path))).toEqual([]);
  // The check itself sees both ways of naming it.
  expect(forks('import { fork as start } from "node:child_process"; start("a.js");')).toBe(true);
  expect(forks('import * as cp from "node:child_process"; cp.fork("a.js");')).toBe(true);
  expect(forks('const { fork } = require("child_process"); fork("a.js");')).toBe(true);
});
