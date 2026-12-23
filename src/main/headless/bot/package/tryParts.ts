/** Start every part of an unpacked package once, before it is used: no network, an empty home folder, a wallet that is thrown away. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openService } from "../background/wallet.js";
import { GUARD_CAPABILITIES } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";

/** Each part with something it answers without a wallet. The connector is started the way Grok starts it. */
export const PARTS = ["agenc-market.mjs", "setup.mjs", "service.mjs"] as const;
const START_MS = 30_000;

const HANDSHAKE = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agenc-setup", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
].map(row => JSON.stringify(row) + "\n").join("");

function start(node: string, args: string[], home: string, input: string | null, enough: (out: string) => boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(node, args, {
      cwd: home, stdio: ["pipe", "pipe", "pipe"], timeout: START_MS, killSignal: "SIGKILL",
      env: { HOME: home, PATH: "/usr/bin:/bin", AGENC_MARKET_HOME: join(home, ".agenc-market"), LC_ALL: "C" },
    });
    let out = "", errors = "";
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); if (input !== null && enough(out)) child.stdin.end(); });
    child.stderr.on("data", (chunk: Buffer) => { errors = (errors + chunk.toString("utf8")).slice(-2000); });
    child.stdin.on("error", () => { /* It ended before it read everything. The code says so. */ });
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0 && enough(out)) resolve(out);
      else reject(new Error(errors.trim().split("\n").at(-1)?.slice(0, 200) || "It ended without an answer."));
    });
    if (input === null) child.stdin.end(); else child.stdin.write(input);
  });
}

/** The names of the tools a connector without a wallet offers. */
export function toolsOffered(node: string, connector: string, home: string): Promise<string[]> {
  const answered = (out: string) => out.split("\n").some(line => line.includes('"id":2'));
  return start(node, [connector], home, HANDSHAKE, answered).then(out => {
    const row = out.split("\n").find(line => line.includes('"id":2'))!;
    const { result } = JSON.parse(row) as { result?: { tools?: { name: string }[] } };
    if (result?.tools === undefined || result.tools.length === 0) throw new Error("The connector offers no tools.");
    return result.tools.map(tool => tool.name);
  });
}

/** Opened as the background part opens it. That one refuses a service that lacks one of these, and nobody could set up a wallet. */
async function walletServes(node: string, service: string, home: string): Promise<void> {
  const paths = botPaths(join(home, ".agenc-market"));
  prepareFolders(paths);
  // Nobody listens on this port, so nothing leaves this computer.
  const link = await openService({ argv: [node, service], line: { rpcUrl: "https://127.0.0.1:9" }, readyMs: START_MS })({
    paths, network: "mainnet", unlockSecret: randomBytes(32).toString("base64"), onEvent() {}, log() {},
  });
  try {
    const { capabilities } = await link.owner.call("overview", { localOnly: true });
    if (!GUARD_CAPABILITIES.every(name => capabilities.includes(name))) throw new Error("Its wallet service does not fit it.");
  } finally { await link.close(); }
}

/** Answers the tools it offers a chat. */
export async function tryParts(node: string, folder: string): Promise<string[]> {
  const home = mkdtempSync(join(tmpdir(), "agenc-try-"));
  try {
    const tools = await toolsOffered(node, join(folder, "agenc-market.mjs"), home);
    await start(node, [join(folder, "setup.mjs"), "--version"], home, null, out => out.trim() !== "");
    await walletServes(node, join(folder, "service.mjs"), home);
    return tools;
  } finally { rmSync(home, { recursive: true, force: true }); }
}
