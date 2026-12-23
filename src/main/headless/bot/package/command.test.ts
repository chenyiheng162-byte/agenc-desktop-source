/** The shipped command itself: what it hands on from whoever calls it to the programs that hold the keys. */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string, command: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-command-")));
  const folder = join(root, "0.1.39");
  mkdirSync(folder);
  command = join(folder, "agenc-market");
  copyFileSync(join(import.meta.dirname, "../../../../../packaging/bot/agenc-market"), command);
  writeFileSync(join(folder, "setup.mjs"), "");
  // Says how it was started. With `wait` as its second word it stays.
  writeFileSync(join(folder, "agenc-market.mjs"), `import { execFileSync } from "node:child_process";
const { NODE_OPTIONS, NODE_TLS_REJECT_UNAUTHORIZED, AGENC_MARKET_SERVICE, NODE_EXTRA_CA_CERTS } = process.env;
process.stdout.write(JSON.stringify({ loaded: globalThis.loaded === true, NODE_OPTIONS, NODE_TLS_REJECT_UNAUTHORIZED, AGENC_MARKET_SERVICE, NODE_EXTRA_CA_CERTS,
  core: execFileSync("/bin/sh", ["-c", "ulimit -c"], { encoding: "utf8" }).trim() }) + "\\n");
if (process.argv[3] === "wait") setInterval(() => {}, 1000);\n`);
  writeFileSync(join(root, "loaded.cjs"), "globalThis.loaded = true;\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const env = () => ({ HOME: root, PATH: process.env.PATH, NODE_OPTIONS: `--require ${join(root, "loaded.cjs")}`, NODE_TLS_REJECT_UNAUTHORIZED: "0",
  AGENC_MARKET_SERVICE: join(root, "loaded.cjs"), NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/ca-certificates.crt" });

describe.each(["owner", "run"])("agenc-market %s", word => {
  it("loads nothing that the settings of its caller name, and leaves no picture of its memory after a crash", () => {
    const { status, stdout } = spawnSync(command, [word], { env: env(), encoding: "utf8", timeout: 20_000 });
    expect(status).toBe(0);
    // The certificates of the computer's own network stay.
    expect(JSON.parse(stdout)).toEqual({ loaded: false, core: "0", NODE_EXTRA_CA_CERTS: "/etc/ssl/certs/ca-certificates.crt" });
  });

  it("opens no debugger for a signal, and goes on", async () => {
    const child = spawn(command, [word, "wait"], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    child.stderr.on("data", part => { said += String(part); });
    try {
      await new Promise(resolve => child.stdout.once("data", resolve));
      child.kill("SIGUSR1");
      await new Promise(resolve => { setTimeout(resolve, 1_500); });
      expect({ said, code: child.exitCode, signal: child.signalCode }).toEqual({ said: "", code: null, signal: null });
    } finally { child.kill("SIGKILL"); }
  });
});
