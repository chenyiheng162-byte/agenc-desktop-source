/** A disk that is full for one moment. The limit on a file's length stands in for it: a write takes a part and tells it only by its count. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openEvents } from "./events.js";
import { readWhole } from "./lines.js";

let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bot-full-"));
  await build({ stdin: { contents: 'export * from "./events.js"; export * from "./lines.js";', resolveDir: dirname(fileURLToPath(import.meta.url)), loader: "ts" },
    bundle: true, platform: "node", format: "esm", outfile: join(dir, "store.mjs"), logLevel: "warning" });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const withLittleRoom = (body: string) => {
  writeFileSync(join(dir, "run.mjs"), `import { execFileSync } from "node:child_process"; import { openEvents, writeWhole } from "./store.mjs"; const dir = ${JSON.stringify(dir)};
    const room = () => execFileSync("prlimit", ["--pid", String(process.pid), "--fsize=unlimited"]);\n${body}`);
  return execFileSync("/bin/sh", ["-c", `trap '' XFSZ; ulimit -S -f 16; exec "${process.execPath}" "${join(dir, "run.mjs")}"`], { encoding: "utf8" });
};

it.skipIf(process.platform !== "linux")("leaves no half line between two events, and the next start reads them all", () => {
  const said = withLittleRoom(`const events = openEvents(dir + "/events.jsonl");
    let kept = 0;
    for (;; kept++) try { events.add("step:" + kept, { type: "step", op: "op", what: "x".repeat(60), state: "begun" }); } catch (error) { console.log(error.code); break; }
    room();
    events.add("step:later", { type: "step", op: "op", what: "there is room again", state: "done" });
    console.log(kept + 1);`);
  const [code, count] = said.trim().split("\n");
  expect(code).toBe("EFBIG");
  const events = openEvents(join(dir, "events.jsonl"));
  expect(events.all()).toHaveLength(Number(count));
  expect(events.has("step:later")).toBe(true);
  events.close();
});

it.skipIf(process.platform !== "linux")("keeps the old file whole when the new one does not fit", () => {
  const said = withLittleRoom(`writeWhole(dir + "/asks.json", JSON.stringify(["old"]));
    try { writeWhole(dir + "/asks.json", JSON.stringify(["new".repeat(20_000)])); console.log("written"); } catch (error) { console.log(error.code); }`);
  expect(said.trim()).toBe("EFBIG");
  expect(readWhole(join(dir, "asks.json"))).toEqual(["old"]);
  expect(readdirSync(dir).filter(name => name.startsWith(".asks"))).toEqual([]);
  expect(readFileSync(join(dir, "asks.json"), "utf8")).toBe('["old"]');
});
