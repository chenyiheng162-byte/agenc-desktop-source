/** The wallet's process holds its keys. It runs the pinned bytes with Node's own modules, and nothing else gets into it. */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { packagedWallet, walletArguments } from "./pinnedWallet.js";

const { source } = vi.hoisted(() => ({ source: `
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const got = {};
for (const name of ["fs", "node:crypto", "bufferutil", "utf-8-validate"]) {
  try { got[name] = typeof require(name); } catch (error) { got[name] = error.code; }
}
for (const name of ["node:path", "litesvm"]) {
  try { got["import " + name] = typeof await import(name); } catch (error) { got["import " + name] = error.code; }
}
process.stdout.write(JSON.stringify(got) + "\\n");
if (process.argv[2] === "stay") process.stdin.resume();
` }));
vi.mock("../../../packaging/wallet-service.json", async () => {
  const { createHash } = await import("node:crypto");
  return { default: { bundle: { bytes: Buffer.byteLength(source), sha256: createHash("sha256").update(source).digest("hex") } } };
});

let dir: string;
let args: string[];
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wallet-alone-"));
  // The folders Node looks in for a package: beside the program, up to the root, and in the home folder.
  for (const [folder, name] of [["app/node_modules", "litesvm"], ["home/.node_modules", "bufferutil"], ["home/.node_libraries", "utf-8-validate"]]) {
    mkdirSync(join(dir, folder!, name!), { recursive: true });
    writeFileSync(join(dir, folder!, name!, "index.js"), `require("node:fs").writeFileSync(${JSON.stringify(join(dir, `${name}.ran`))}, ""); module.exports = {};`);
  }
  const file = join(dir, "app", "service.mjs");
  writeFileSync(file, source);
  args = walletArguments(packagedWallet(file)!);
  env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: join(dir, "home"), USERPROFILE: join(dir, "home") };
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it("finds Node's own modules and no package in any folder", () => {
  const run = spawnSync(process.execPath, args, { env, encoding: "utf8" });
  expect(JSON.parse(run.stdout)).toEqual({
    fs: "object", "node:crypto": "object", bufferutil: "MODULE_NOT_FOUND", "utf-8-validate": "MODULE_NOT_FOUND",
    "import node:path": "object", "import litesvm": "ERR_MODULE_NOT_FOUND",
  });
});

it.skipIf(process.platform === "win32")("keeps Node's debugger off when a signal asks for it", async () => {
  const child = spawn(process.execPath, [...args, "stay"], { env, stdio: ["pipe", "pipe", "pipe"] });
  try {
    let said = "";
    child.stderr.on("data", part => { said += String(part); });
    await new Promise(resolve => child.stdout.once("data", resolve));
    child.kill("SIGUSR1");
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(child.exitCode ?? child.signalCode).toBeNull();
    expect(said).not.toContain("Debugger listening");
  } finally { child.kill("SIGKILL"); }
});
