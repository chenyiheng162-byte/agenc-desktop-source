/**
 * Desktop asks each agent's CLI for its version when the Agent list opens and before a chat starts. The program can lie in a
 * folder its own chats write, so it is asked inside the wall, with nothing to write but its own folders.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as daemonCli from "../daemon/cli.js";
import * as confinement from "./confinement.js";
import { detectHarness, HARNESSES, type HarnessId } from "./harnesses.js";
import { detectAgent, detectConnect } from "./outsideAgentsBoot.js";
import * as ownSession from "./ownSession.js";
import { readSignInState } from "./signInState.js";
import { versionInWall, wallStarts } from "./versionCheck.js";
import { linuxAccess, macAccess } from "./wallModel.js";

vi.mock("electron", () => ({ app: { getPath: (name: string) => join(import.meta.dirname, "..", "..", "..", "tmp", "no-profile", name) }, BrowserWindow: {} }));

const cleanup: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

/** A made-up home with Claude Code's own install as its installer leaves it, under the checkout (not the temporary folder). */
function home(says = "echo '2.1.327 (Claude Code)'") {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "version-check-")));
  cleanup.push(at);
  const versions = join(at, ".local", "share", "claude", "versions");
  for (const folder of [versions, join(at, ".ssh"), join(at, "temp"), join(at, "elsewhere")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(at, ".ssh", "id_fixture"), "FIXTURE\n");
  writeFileSync(join(versions, "claude"), `#!/bin/sh\n${says}\n`, { mode: 0o755 });
  return { at, versions, temp: join(at, "temp") };
}
const depsOf = (h: ReturnType<typeof home>) => ({ home: h.at, userDataPath: join(h.at, "ud"), walletSocketDir: join(h.at, "wallet"), tmpRoot: h.temp, uid: process.getuid?.() ?? 0 });

describe("an agent's version", () => {
  it.each((["darwin", "linux"] as const).flatMap(platform => (Object.keys(HARNESSES) as HarnessId[]).map(id => [platform, id] as const)))(
    "is asked in the wall on %s: %s", async (platform, id) => {
      const h = home();
      const asked: Array<{ file: string; args: readonly string[]; env: Record<string, string>; profile: string | null }> = [];
      const execute = async (file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }): Promise<ownSession.PipedRun> => {
        asked.push({ file, args, env: options.env, profile: args[0] === "-f" ? readFileSync(args[1]!, "utf8") : null });
        expect(options.cwd.startsWith(join(h.temp, "agenc-version-"))).toBe(true);
        return { stdout: "", stderr: "agent 9.9.9\n", code: 0, timedOut: false, overflow: false };
      };
      const env = { PATH: h.versions, HOME: h.at, AGENC_MARKET_RPC_URL: "https://key", SSH_AUTH_SOCK: "/s" };
      const tool = platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap";
      const answer = await versionInWall({ ...depsOf(h), platform, confinementToolForTests: () => ({ ok: true, tool }), execute }, id, join(h.versions, "claude"), ["--version"], env);
      // Some say it on stderr only.
      expect(answer).toBe("agent 9.9.9\n");
      const [run] = asked;
      expect(run!.file).toBe(tool);
      expect(run!.args.slice(-2)).toEqual([join(h.versions, "claude"), "--version"]);
      for (const name of ["AGENC_MARKET_RPC_URL", "SSH_AUTH_SOCK"]) expect(run!.env).not.toHaveProperty(name);
      const access = (path: string) => run!.profile !== null ? macAccess(run!.profile, join(h.at, path)) : linuxAccess(run!.args, join(h.at, path));
      expect(access(".ssh/id_fixture")).toBe("none");
      expect(access("elsewhere/x")).toBe("read");
      // Its folder is gone afterwards.
      expect(readdirSync(h.temp)).toEqual([]);
    });

  it("is left out when the program fails, and none is asked where no wall is to be had", async () => {
    const h = home();
    const ran: string[] = [];
    const ask = (code: number | null, tool: "bwrap" | null) => detectHarness("claude-code", { PATH: h.versions }, (file, args) => versionInWall({ ...depsOf(h), platform: "linux",
      confinementToolForTests: () => tool === null ? { ok: false, reason: "none" } : { ok: true, tool }, execute: async command => { ran.push(command); return { stdout: "x", stderr: "", code, timedOut: false, overflow: false }; } },
      "claude-code", file, args, {}));
    expect(await ask(1, "bwrap")).toMatchObject({ installed: true, version: null });
    expect(await ask(null, "bwrap")).toMatchObject({ installed: true, version: null });
    expect(await ask(0, null)).toMatchObject({ installed: true, version: null });
    expect(ran).toEqual(["bwrap", "bwrap"]);
  });

  it("and every other check Desktop makes by itself writes the agent's own folders only, and finds what the person's variables moved closed", async () => {
    const h = home();
    const moved = join(h.at, "moved");
    for (const folder of [join(moved, "gh"), join(h.at, ".claude")]) mkdirSync(folder, { recursive: true });
    const env = { PATH: h.versions, HOME: h.at };
    const asked: Array<readonly string[]> = [];
    const deps = { ...depsOf(h), platform: "linux" as const, confinementToolForTests: () => ({ ok: true as const, tool: "bwrap" as const }), baseEnv: () => env,
      placeEnv: () => ({ ...env, XDG_CONFIG_HOME: moved }),
      execute: async (_file: string, args: readonly string[]) => { asked.push(args); return { stdout: '{"loggedIn":true}', code: 0, timedOut: false, overflow: false, finished: true }; } };
    const cli = join(h.versions, "claude");
    await versionInWall(deps, "claude-code", cli, ["--version"], env);
    expect(await readSignInState({ ...deps, clientVersion: "test", spawnPiped: () => { throw new Error("not asked"); },
      detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: cli, version: null }) }, "claude-code")).toBe("signed-in");
    expect(asked.map(args => args.at(-1))).toEqual(["--version", "--json"]);
    for (const args of asked) {
      expect(["moved/gh/hosts.yml", ".ssh/id_fixture", "elsewhere/x", ".claude/x"].map(path => linuxAccess(args, join(h.at, path)))).toEqual(["none", "none", "read", "write"]);
    }
    // The third, an agent's plan windows, builds its wall from the same plan.
    const own = readdirSync(import.meta.dirname).filter(file => file.endsWith(".ts") && !file.includes(".test.")).filter(file => /\bconfigDir: dir\b/.test(readFileSync(join(import.meta.dirname, file), "utf8")));
    expect(own).toEqual([]);
    expect(readFileSync(join(import.meta.dirname, "cliPlanWindows.ts"), "utf8")).toContain("checkPlan(deps, harness, dir, baseEnv)");
  });

  it.skipIf(!confinement.confinementAvailable().ok || process.platform === "win32")("is asked in the wall for the Agent list and for Connect, and as before where no wall is to be had", async () => {
    const h = home();
    // Only the made-up program is to be found, never one of the person's.
    vi.spyOn(daemonCli, "spawnPathEnv").mockReturnValue({ PATH: h.versions, HOME: h.at });
    const cli = join(h.versions, "claude");
    const wall = confinement.confinementAvailable();
    const run = vi.spyOn(ownSession, "runPiped");
    const answer = { stdout: "2.1.999 (Claude Code)\n", code: 0, timedOut: false, overflow: false };
    if (process.platform === "linux") {
      // Bubblewrap is there and is not let: the made-up program answers itself, as where there is none.
      run.mockResolvedValue({ ...answer, stdout: "", code: 1 });
      for (const ask of [detectAgent, detectConnect]) expect(await ask("claude-code")).toMatchObject({ path: cli, version: "2.1.327 (Claude Code)" });
      // Asked with a program of the system's only, and until it was let once. One that is only slow was not refused.
      expect(run.mock.calls.map(([, args]) => args.at(-1))).toEqual(["/usr/bin/true", "/usr/bin/true"]);
      run.mockResolvedValue({ ...answer, stdout: "", code: null, timedOut: true });
      expect(await detectAgent("claude-code")).toMatchObject({ path: cli, version: null });
      run.mockResolvedValue(answer);
      expect(await wallStarts()).toBe(true);
    }
    run.mockReset().mockResolvedValue(answer);
    for (const ask of [detectAgent, detectConnect]) {
      expect(await ask("claude-code")).toMatchObject({ installed: true, path: cli, version: "2.1.999 (Claude Code)" });
      const [file, args] = run.mock.lastCall!;
      expect({ file, program: args.slice(-2) }).toEqual({ file: wall.ok ? wall.tool : "", program: [cli, "--version"] });
    }
    expect(run).toHaveBeenCalledTimes(2);
    vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: false, reason: "none here" });
    for (const ask of [detectAgent, detectConnect]) expect(await ask("claude-code")).toMatchObject({ path: cli, version: "2.1.327 (Claude Code)" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("is asked nowhere in the main process but through detectAgent and detectConnect", () => {
    const main = join(import.meta.dirname, "..");
    const callers = (readdirSync(main, { recursive: true }) as string[]).map(file => file.replaceAll("\\", "/")).filter(file => file.endsWith(".ts") && !file.includes(".test."))
      .filter(file => /\bdetect(?:Harness|ConnectAgent)\(/.test(readFileSync(join(main, file), "utf8").replace(/export async function detect\w+\(/g, "")));
    expect(callers).toEqual(["outsideAgents/outsideAgentsBoot.ts"]);
  });

  it.skipIf(process.platform === "win32")("is asked without the person's AI keys, in the wall and where there is none", async () => {
    const h = home('echo "2.1.327 (Claude Code)${ANTHROPIC_API_KEY:+ with a key}"');
    vi.spyOn(daemonCli, "spawnPathEnv").mockReturnValue({ PATH: h.versions, HOME: h.at, ANTHROPIC_API_KEY: "invented" });
    const run = vi.spyOn(ownSession, "runPiped").mockResolvedValue({ stdout: "2.1.999 (Claude Code)\n", code: 0, timedOut: false, overflow: false });
    const available = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: true, tool: "/usr/bin/bwrap" });
    for (const ask of [detectAgent, detectConnect]) {
      expect(await ask("claude-code")).toMatchObject({ version: "2.1.999 (Claude Code)" });
      expect(run.mock.lastCall![2].env).not.toHaveProperty("ANTHROPIC_API_KEY");
    }
    available.mockReturnValue({ ok: false, reason: "none here" });
    for (const ask of [detectAgent, detectConnect]) expect(await ask("claude-code")).toMatchObject({ version: "2.1.327 (Claude Code)" });
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it("hears the version of a program that also tries to write elsewhere and to read what is closed, which it cannot", async () => {
    const h = home('echo made > "$HOME/elsewhere/made"\ncat "$HOME/.ssh/id_fixture"\necho "2.1.327 (Claude Code)"');
    const answer = await versionInWall(depsOf(h), "claude-code", join(h.versions, "claude"), ["--version"], { PATH: "/usr/bin:/bin", HOME: h.at });
    expect(answer).toBe("2.1.327 (Claude Code)\n");
    expect(existsSync(join(h.at, "elsewhere", "made"))).toBe(false);
  });
});
