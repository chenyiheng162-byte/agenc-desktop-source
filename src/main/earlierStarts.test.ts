/** The two scripts AgenC Desktop up to 0.1.38 still starts on this program as Node: both go on, on the bundled Core's Node. */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("electron-updater", () => ({ default: { DebUpdater: class {} } }));

import { CLEAN_START_SCRIPT, CLEAN_START_SHELL, DEB_RELAUNCH_HELPER_SOURCE } from "./debPackageUpdater.js";
import { earlierStart, runEarlierStart } from "./earlierStarts.js";

const resourcesPath = "/opt/AgenC/resources";
const bridge = `${resourcesPath}/outside-agents/market-bridge.mjs`;
const launch = (args: string[], options: Partial<Parameters<typeof earlierStart>[0]> = {}) =>
  earlierStart({ packaged: true, platform: "linux", env: { ELECTRON_RUN_AS_NODE: "1" }, args, resourcesPath, ...options });

describe("which starts are an earlier version's", () => {
  it("knows the packaged bridge with its own arguments, on Linux and on a Mac", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(launch([bridge, "--credential", "/home/ada/key.json"], { platform }))
        .toEqual({ kind: "bridge", args: [bridge, "--credential", "/home/ada/key.json"] });
      expect(launch([bridge], { platform })).toEqual({ kind: "bridge", args: [bridge] });
    }
  });

  it("knows the relaunch helper by its whole text, which is the text 0.1.25 shipped", () => {
    expect(readFileSync(resolve("tests/fixtures/shipped-025/deb-relaunch.cjs"), "utf8")).toBe(DEB_RELAUNCH_HELPER_SOURCE);
    expect(launch(["-e", DEB_RELAUNCH_HELPER_SOURCE])).toEqual({ kind: "relaunch", args: ["-e", DEB_RELAUNCH_HELPER_SOURCE] });
  });

  it("takes nothing else: no other script, no other code, no more arguments", () => {
    for (const args of [[], ["/tmp/market-bridge.mjs"], [`${resourcesPath}/agenc-web/host.mjs`], ["-e", "console.log(1)"], ["-p", "1"],
      ["-e", `${DEB_RELAUNCH_HELPER_SOURCE} `], ["-e", DEB_RELAUNCH_HELPER_SOURCE, "more"], ["--require", "/tmp/a.cjs", bridge]]) {
      expect(launch(args), args.join(" ").slice(0, 60)).toBeNull();
    }
  });

  it("is a normal start without the variable, in a development copy, on Windows, and for the helper on a Mac", () => {
    expect(launch([bridge], { env: {} })).toBeNull();
    expect(launch([bridge], { packaged: false })).toBeNull();
    expect(launch([bridge], { platform: "win32" })).toBeNull();
    expect(launch(["-e", DEB_RELAUNCH_HELPER_SOURCE], { platform: "darwin" })).toBeNull();
  });
});

describe("an installation that cannot run them", () => {
  it("says why and ends with an error", () => {
    const said: string[] = [];
    const run = (core: () => undefined) =>
      runEarlierStart({ kind: "bridge", args: [bridge] }, { platform: "linux", env: {}, core, say: line => { said.push(line); } });
    expect(run(() => undefined)).toBe(1);
    expect(run(() => { throw new Error("Packaged AgenC Core integrity check failed: node"); })).toBe(1);
    expect(said).toEqual(["AgenC Desktop is missing files. Install it again.\n", "AgenC: Packaged AgenC Core integrity check failed: node\n"]);
  });
});

describe.skipIf(process.platform === "win32")("as programs", () => {
  let root: string, program: string, script: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "agenc-earlier-start-"));
    mkdirSync(join(root, "outside-agents"));
    script = join(root, "outside-agents", "market-bridge.mjs");
    // A bridge: answers each line with what it got, and ends with 7 when its input closes.
    writeFileSync(script, `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin }))
  console.log(JSON.stringify({ line, args: process.argv.slice(2), node: process.env.ELECTRON_RUN_AS_NODE ?? null, kept: process.env.KEPT, library: process.env.LD_LIBRARY_PATH ?? null }));
process.exitCode = 7;
`);
    writeFileSync(join(root, "updater.cjs"), "exports.DebUpdater = class {};\n");
    const built = join(root, "app.cjs");
    // The program as it starts: macEarlyLock.ts does the same with Electron's values.
    buildSync({ platform: "node", bundle: true, outfile: built, alias: { "electron-updater": join(root, "updater.cjs") }, stdin: { resolveDir: process.cwd(), contents: `
      import { earlierStart, runEarlierStart } from "./src/main/earlierStarts";
      const [, , platform, ...args] = process.argv;
      const start = earlierStart({ packaged: true, platform, env: process.env, args, resourcesPath: ${JSON.stringify(root)} });
      if (start === null) { console.log("window"); process.exit(0); }
      process.exit(runEarlierStart(start, { platform, env: process.env, say: line => process.stderr.write(line),
        core: () => ({ nodeCommand: process.execPath, nodeLibraryPath: "/core/lib" }) }));
    ` } });
    program = join(root, "agenc-desktop");
    writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${built}" "$TEST_PLATFORM" "$@"\n`);
    chmodSync(program, 0o755);
  });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  const ask = async (child: ChildProcess, line: string): Promise<unknown> => {
    child.stdin!.write(`${line}\n`);
    let text = "";
    while (!text.includes("\n")) text += String((await once(child.stdout!, "data"))[0]);
    return JSON.parse(text);
  };

  it("the bridge answers over the agent's pipes, keeps the entry's settings and gives back its exit code", async () => {
    const child = spawn(program, [script, "--paired", "/key"], { env: { ELECTRON_RUN_AS_NODE: "1", KEPT: "yes", TEST_PLATFORM: "linux" } });
    expect(await ask(child, "one")).toEqual({ line: "one", args: ["--paired", "/key"], node: null, kept: "yes", library: "/core/lib" });
    expect(await ask(child, "two")).toMatchObject({ line: "two" });
    child.stdin.end();
    expect(await once(child, "exit")).toEqual([7, null]);
  });

  it("on a Mac it ends at once with one line for the agent's log, and runs nothing", async () => {
    const child = spawn(program, [script], { env: { ELECTRON_RUN_AS_NODE: "1", TEST_PLATFORM: "darwin" } });
    let out = "", said = "";
    child.stdout.on("data", chunk => { out += String(chunk); });
    child.stderr.on("data", chunk => { said += String(chunk); });
    expect(await once(child, "close")).toEqual([1, null]);
    expect({ out, said }).toEqual({ out: "", said: "AgenC Market: an earlier AgenC Desktop made this connection and it no longer starts. " +
      "Open AgenC Desktop to renew it, or pair this client again.\n" });
  });

  it.skipIf(process.platform !== "linux" || !existsSync(CLEAN_START_SHELL))(
    "the helper an earlier .deb starts is ready in time, waits for that version to quit and opens this one", async () => {
      const marker = join(root, "opened.json"), log = join(root, "updates.log");
      const opened = join(root, "opened.cjs");
      writeFileSync(opened, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ args: process.argv.slice(2), mark: process.env.MARK }));\n`);
      const old = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], { stdio: "ignore" });
      // As 0.1.38 starts it (its debPackageUpdater.ts): this program, in Node mode, with nothing else in its environment.
      const wrapper = join(root, "installed");
      writeFileSync(wrapper, `#!/bin/sh\nTEST_PLATFORM=linux exec "${program}" "$@"\n`, { mode: 0o755 });
      const helper = spawn(CLEAN_START_SHELL, ["-c", CLEAN_START_SCRIPT, "agenc-relaunch", wrapper, "-e", DEB_RELAUNCH_HELPER_SOURCE],
        { env: { ELECTRON_RUN_AS_NODE: "1" }, cwd: "/", detached: true, stdio: ["pipe", "pipe", "ignore"] });
      let early: unknown = null;
      helper.once("exit", code => { early = code; });
      helper.stdin.end(JSON.stringify({ pid: old.pid, executable: process.execPath, argv: [opened, "--user-data-dir=/tmp/x"],
        env: { MARK: "kept" }, cwd: root, version: "0.1.39", log, waitExitMs: 20_000 }));
      expect(String((await once(helper.stdout, "data"))[0])).toBe("ready\n");
      expect(early).toBeNull();
      expect(existsSync(marker)).toBe(false);
      await once(old, "exit");
      await vi.waitFor(() => expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ args: ["--user-data-dir=/tmp/x"], mark: "kept" }),
        { timeout: 10_000, interval: 50 });
      await vi.waitFor(() => expect(early).toBe(0), { timeout: 5_000, interval: 50 });
      expect(readFileSync(log, "utf8")).toMatch(/started AgenC 0\.1\.39 \(pid \d+\)/);
    });

  it("another start with the variable opens the app", async () => {
    const child = spawn(program, ["-e", "require('fs')"], { env: { ELECTRON_RUN_AS_NODE: "1", TEST_PLATFORM: "linux" } });
    expect(String((await once(child.stdout, "data"))[0])).toBe("window\n");
  });
});
