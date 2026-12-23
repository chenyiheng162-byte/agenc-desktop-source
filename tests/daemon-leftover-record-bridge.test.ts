import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// After a restart of the computer Core's record still names its old process
// number, and another program can have it. The Core this app ships then refuses
// every start, so the app stayed without agents.
// The real connection code runs here against a script that stands in for Core.
const mocks = vi.hoisted(() => ({ userData: "", home: "", command: "" }));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => mocks.userData }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({ AGENC_HOME: mocks.home }), resolveAgencCommand: () => mocks.command,
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({ AGENC_HOME: mocks.home }),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
import { DaemonBridge } from "../src/main/daemon.js";

/** `agenc daemon start` with the start rule and the words of Core 6a286a6a. */
const STAND_IN_CORE = `#!${process.execPath}
const { spawn } = require("node:child_process");
const { existsSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const file = name => join(process.env.AGENC_HOME, name);
if (process.argv[4] !== "--foreground") {
  try {
    process.kill(JSON.parse(readFileSync(file("daemon-runtime.json"), "utf8")).pid, 0);
    console.error("agenc: refusing daemon start: daemon process start identity does not match its sidecar");
    process.exit(1);
  } catch { /* no record, or no such process */ }
  spawn(process.execPath, [__filename, "daemon", "start", "--foreground"], { detached: true, stdio: "ignore" }).unref();
  const timer = setInterval(() => { if (existsSync(file("up"))) { clearInterval(timer); process.exit(0); } }, 10);
} else {
  const identity = { pid: process.pid, instanceId: "started-now", processStart: "now", runtimeVersion: "0.19.38", commit: "test", buildTime: "today" };
  const answers = { initialize: { protocolVersion: "1.39.0", protocol: { version: "1.39.0" }, capabilities: {}, daemonIdentity: identity },
    "health.ready": { uptimeMs: 1 }, "session.list": { sessions: [] }, "agent.list": { agents: [] }, "daemon.shutdown": {} };
  rmSync(file("daemon.sock"), { force: true });
  require("node:net").createServer(socket => {
    socket.on("error", () => {});
    require("node:readline").createInterface({ input: socket }).on("line", line => {
      const { id, method } = JSON.parse(line);
      const answer = answers[method] ? { result: answers[method] } : { error: { code: -32601, message: "Unknown method" } };
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, ...answer }) + "\\n", () => { if (method === "daemon.shutdown") process.exit(0); });
    });
  }).listen(file("daemon.sock"), () => {
    writeFileSync(file("daemon.cookie"), "cookie");
    writeFileSync(file("daemon-runtime.json"), JSON.stringify(identity));
    writeFileSync(file("daemon.pid"), process.pid + "\\n");
    writeFileSync(file("up"), "");
  });
}
`;

let root: string;
let other: ChildProcess;
let bridge: DaemonBridge;
const closing: (() => Promise<unknown>)[] = [];

/** When a process started, in the words Core records. */
async function startOf(pid: number): Promise<string> {
  if (process.platform === "linux") {
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ");
    return `linux:${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${fields[19]}`;
  }
  const ps = spawn("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { LANG: "C", LC_ALL: "C", PATH: "/usr/bin:/bin" } });
  return `darwin-lstart-seconds:${String((await once(ps.stdout, "data"))[0]).trim()}`;
}
/** A start of the same kind, from before the computer was restarted. */
const EARLIER = process.platform === "linux" ? "linux:00000000-0000-4000-8000-000000000000:4711"
  : "darwin-lstart-seconds:Wed Nov 25 09:12:44 2026";

function leaveRecord(fields: Record<string, unknown> = {}): { readonly record: string; readonly pid: string } {
  mkdirSync(mocks.home, { recursive: true, mode: 0o700 });
  const left = { pid: `${other.pid}\n`, record: JSON.stringify({ pid: other.pid, instanceId: "before-the-restart", processStart: EARLIER,
    runtimeVersion: "0.19.38", commit: "test", buildTime: "today", startedAt: "2026-11-25T08:12:44.000Z", ...fields }) };
  writeFileSync(join(mocks.home, "daemon-runtime.json"), left.record);
  writeFileSync(join(mocks.home, "daemon.pid"), left.pid);
  return left;
}
const files = () => ({ record: readFileSync(join(mocks.home, "daemon-runtime.json"), "utf8"), pid: readFileSync(join(mocks.home, "daemon.pid"), "utf8") });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "leftover-"));
  Object.assign(mocks, { userData: root, home: join(root, "core"), command: join(root, "agenc") });
  writeFileSync(mocks.command, STAND_IN_CORE);
  chmodSync(mocks.command, 0o700);
  other = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
  await once(other.stdout!, "data");
  bridge = new DaemonBridge();
  bridge.setPush(() => {});
});

afterEach(async () => {
  await bridge.stop();
  for (const close of closing.splice(0)) await close();
  const exited = once(other, "exit");
  other.kill("SIGKILL");
  await exited;
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("a record Core left behind whose process number another program has", () => {
  it("does not keep the app without agents", async () => {
    const left = leaveRecord();
    await bridge.start();
    expect(bridge.snapshot.statusDetail).toBeNull();
    expect(bridge.snapshot.status).toBe("connected");
    // Moved aside, not deleted. The new Core has its own record, and the other program still runs.
    expect(readFileSync(join(mocks.home, "daemon-runtime.json.left-behind"), "utf8")).toBe(left.record);
    expect(readFileSync(join(mocks.home, "daemon.pid.left-behind"), "utf8")).toBe(left.pid);
    expect(JSON.parse(files().record).instanceId).toBe("started-now");
    expect(other.exitCode ?? other.signalCode).toBeNull();
    // It is the app's own Core: it ends with the app.
    const started = Number(files().pid);
    await bridge.stop();
    expect(() => process.kill(started, 0)).toThrow();
  });

  it.each([
    ["the process may be Core itself", async () => leaveRecord({ processStart: await startOf(other.pid!) })],
    ["the recorded start cannot be compared", async () => leaveRecord({ processStart: "another-kind:4711" })],
    ["there is no recorded start", async () => leaveRecord({ processStart: undefined })],
    ["Core uses pipes and has no socket to ask", async () => leaveRecord({ transport: "stdio" })],
    ["something answers on the socket", async () => {
      const left = leaveRecord();
      const server = createServer(socket => socket.end());
      closing.push(() => new Promise(resolve => server.close(resolve)));
      server.listen(join(mocks.home, "daemon.sock"));
      await once(server, "listening");
      return left;
    }],
    ["the socket cannot be asked", async () => {
      const left = leaveRecord();
      symlinkSync("daemon.sock", join(mocks.home, "daemon.sock"));
      return left;
    }],
    ["the folder is not the app's own", async () => {
      mocks.home = join(root, "somebody-elses-core");
      return leaveRecord();
    }],
  ])("stays where it is when %s", async (_reason, leave) => {
    const left = await leave();
    await bridge.start();
    expect(bridge.snapshot.status).toBe("disconnected");
    expect(bridge.snapshot.statusDetail).toContain("refusing daemon start: daemon process start identity does not match its sidecar");
    expect(files()).toEqual(left);
    expect(existsSync(join(mocks.home, "daemon-runtime.json.left-behind"))).toBe(false);
    expect(other.exitCode ?? other.signalCode).toBeNull();
  });

  it("stays where it is when another start writes its own record meanwhile", async () => {
    const { moveLeftoverCoreRecord } = await import("../src/main/daemon/leftoverRecord.js");
    leaveRecord();
    const moving = moveLeftoverCoreRecord(mocks.home, mocks.userData);
    const newer = leaveRecord({ instanceId: "started-meanwhile" });
    expect(await moving).toBe(false);
    expect(files()).toEqual(newer);
  });
});
