// AGENC_MARKET_RPC_URL is read by Market alone. No program the app starts has it in its environment, but the person's
// own terminal tab and a new version an update starts, which have all the person launched the app with.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RPC = "https://rpc.example.test/?api-key=invented-0123456789";
let folder = "";

/** Programs that write down the environment they were started with, by their name. */
function standIns(names: readonly string[]): string {
  const bin = join(folder, "bin");
  mkdirSync(bin);
  mkdirSync(join(folder, "seen"));
  for (const name of names) {
    writeFileSync(join(bin, name), `#!/bin/sh\n/usr/bin/env > "${join(folder, "seen", name)}"\necho '{"ok":true}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}
const seen = (name: string): string => readFileSync(join(folder, "seen", name), "utf8");

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "agenc-rpc-variable-"));
  vi.stubEnv("AGENC_MARKET_RPC_URL", RPC);
  vi.resetModules();
  vi.doMock("electron", () => ({
    app: { isPackaged: false, isReady: () => true, getPath: () => join(folder, "profile"), getVersion: () => "test" },
    safeStorage: { isEncryptionAvailable: () => false }, shell: {}, net: {}, Notification: class {},
    BrowserWindow: { fromId: () => null, fromWebContents: () => window }, ipcMain: { handle: (name: string, run: (...args: never[]) => unknown) => handlers.set(name, run) },
  }));
});
afterEach(() => {
  vi.doUnmock("electron");
  vi.unstubAllEnvs();
  vi.resetModules();
  handlers.clear();
  rmSync(folder, { recursive: true, force: true });
});
const handlers = new Map<string, (...args: never[]) => unknown>();
const mainFrame = {};
const window = { id: 1, isDestroyed: () => false, webContents: { mainFrame, send: () => {} } };

describe("AGENC_MARKET_RPC_URL", () => {
  it.each([["src/main/index.ts", 1], ["src/main/web/host.ts", 0]] as const)("leaves the environment before %s loads anything that can start a program", (file, place) => {
    const path = resolve(import.meta.dirname, "..", file);
    const imports = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest).statements
      .filter(ts.isImportDeclaration).map((statement) => (statement.moduleSpecifier as ts.StringLiteral).text);
    // Only the launch snapshot, which an update starts the new version with, may come first.
    expect(imports.findIndex((name) => name.endsWith("/marketRpcVariable.js"))).toBe(place);
  });

  it.skipIf(process.platform === "win32")("reaches no command of Core, no sign-in, git, GitHub, model runner, installer or version check", async () => {
    vi.stubEnv("PATH", `${standIns(["agenc", "git", "gh", "ollama", "brew", "claude"])}:/usr/bin:/bin`);
    vi.stubEnv("AGENC_BIN", join(folder, "bin", "agenc"));
    await import("../src/main/marketRpcVariable.js");
    const cli = await import("../src/main/daemon/cli.js");
    const { searchComposerFiles } = await import("../src/main/composerFiles.js");
    const { liveRuntimeDeps } = await import("../src/main/runtimes.js");
    const { detectHarness } = await import("../src/main/outsideAgents/harnesses.js");

    expect(cli.agencSpawnEnv().AGENC_MARKET_RPC_URL).toBeUndefined();
    await cli.runAgencCli(["--version"]);
    expect(seen("agenc")).not.toContain("invented-0123456789");
    await cli.runAgencCli(["kimi-models"], { includeProviderKeys: true });
    expect(seen("agenc")).not.toContain("invented-0123456789");
    await cli.runJsonAuthCommand(cli.createCliBridgeFields(new Set()), ["grok-login", "--json"], 8_000);
    expect(seen("agenc")).not.toContain("invented-0123456789");
    await cli.githubStatus().catch(() => null);
    await searchComposerFiles(folder, "x");
    await liveRuntimeDeps.exec("ollama", ["--version"], 8_000);
    await liveRuntimeDeps.exec("brew", ["--version"], 8_000);
    await detectHarness("claude-code", cli.spawnPathEnv());
    for (const name of ["gh", "git", "ollama", "brew", "claude"]) expect(seen(name), name).not.toContain("invented-0123456789");
    // A program started with no environment named, too.
    expect(execFileSync("/usr/bin/env", { encoding: "utf8" })).not.toContain("invented-0123456789");
  });

  it("still tells Market which connection to use", async () => {
    const { startApp } = await import("./helpers/mac-app.js");
    const { MacKeychain } = await import("./helpers/mac-storage.js");
    const profile = join(folder, "profile");
    mkdirSync(profile);
    const run = await startApp(profile, new MacKeychain());
    try {
      expect(process.env.AGENC_MARKET_RPC_URL).toBeUndefined();
      expect(run.host.connectionState().environment).toBe("127.0.0.1:9");
    } finally { await run.quit(); vi.restoreAllMocks(); }
  });

  it("is in the terminal tab a person opens, and in no tab an agent opens", async () => {
    await import("../src/main/marketRpcVariable.js");
    const { TerminalHost, registerTerminalIpc } = await import("../src/main/terminal.js");
    const started: NodeJS.ProcessEnv[] = [];
    const spawn = (_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      started.push(options.env);
      return { onData: () => ({}), onExit: () => ({}), kill: () => {}, resize: () => {}, write: () => {} };
    };
    const host = new TerminalHost({ loadPty: () => ({ spawn }) as never, platform: "linux", startProcess: (command, args) => ({ command, args: [...args] }) });
    registerTerminalIpc(host);
    const tab = handlers.get("agenc:terminalStart") as unknown as (event: object, tab: object) => { ok: boolean };
    expect(tab({ sender: window.webContents, senderFrame: mainFrame }, { id: "mine", cwd: folder, cols: 80, rows: 24 })).toEqual({ ok: true });
    expect(host.start(1, "agents", folder, 80, 24, { sessionId: "s", windowId: 1, cwd: folder })).toEqual({ ok: true });
    host.startProgram(1, folder, { file: "/bin/sh", args: [], title: "own screen", env: { PATH: "/usr/bin" } }, () => {});
    expect(started.map((env) => env.AGENC_MARKET_RPC_URL)).toEqual([RPC, undefined, undefined]);
    host.killAll();
  });

  it("goes along to a new version that an update starts, and is gone again where that did not work", async () => {
    const { withMarketRpc } = await import("../src/main/marketRpcVariable.js");
    expect(withMarketRpc(() => process.env.AGENC_MARKET_RPC_URL)).toBe(RPC);
    expect(process.env.AGENC_MARKET_RPC_URL).toBeUndefined();
    expect(() => withMarketRpc(() => { throw new Error("no space"); })).toThrow("no space");
    expect(process.env.AGENC_MARKET_RPC_URL).toBeUndefined();
  });

  it("adds nothing where the person did not set it", async () => {
    vi.stubEnv("AGENC_MARKET_RPC_URL", undefined);
    const { marketRpcEnvironment, withMarketRpc } = await import("../src/main/marketRpcVariable.js");
    expect(marketRpcEnvironment()).toEqual({});
    expect(withMarketRpc(() => "AGENC_MARKET_RPC_URL" in process.env)).toBe(false);
    expect(existsSync(join(folder, "seen"))).toBe(false);
  });
});
