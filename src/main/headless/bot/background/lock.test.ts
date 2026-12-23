import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import { takeLock } from "./lock.js";

let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bot-lock-"));
  await build({ stdin: { contents: `import { takeLock } from "./lock.js";
    const [file, at] = process.argv.slice(2);
    while (Date.now() < Number(at));
    const unlock = takeLock(file);
    process.stdout.write(unlock ? "mine" : "taken");
    process.stdin.once("end", () => unlock?.()).resume();`, resolveDir: dirname(fileURLToPath(import.meta.url)), loader: "ts" },
    bundle: true, platform: "node", format: "esm", outfile: join(dir, "ask.mjs"), logLevel: "warning" });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Processes that ask in the same moment. Whoever has it keeps it until all have their answer. */
async function atOnce(file: string, count: number): Promise<string[]> {
  const at = String(Date.now() + 250);
  const asking = Array.from({ length: count }, () => spawn(process.execPath, [join(dir, "ask.mjs"), file, at], { stdio: ["pipe", "pipe", "inherit"] }));
  const said = await Promise.all(asking.map(child => new Promise<string>(resolve => child.stdout.once("data", part => resolve(String(part))))));
  await Promise.all(asking.map(child => new Promise(resolve => { child.once("close", resolve); child.stdin.end(); })));
  return said.sort();
}

it("is had by exactly one of those that ask in the same moment, also the first time", async () => {
  for (let i = 0; i < 12; i++) expect(await atOnce(join(dir, i % 2 ? "kept.db" : `new-${i}.db`), i % 3 ? 2 : 3), String(i)).toEqual(i % 3 ? ["mine", "taken"] : ["mine", "taken", "taken"]);
}, 60_000);

it("stays with who has it, and is free again after that", () => {
  const file = join(dir, "one.db"), unlock = takeLock(file)!, begun = performance.now();
  expect(takeLock(file)).toBeNull();
  expect(performance.now() - begun).toBeLessThan(1_500);
  unlock();
  takeLock(file)!();
});
