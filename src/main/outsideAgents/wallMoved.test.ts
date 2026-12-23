/**
 * Private places a person's variables put elsewhere (their XDG folders, GNUPGHOME, another agent's home): the wall closes
 * them where they are, and leaves an agent what its own docs say it reads.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { movedPlaces, type ConfinementPlan } from "./confinement.js";
import { FakeProcess } from "./chat/fakeProcess.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { OutsideAgentLauncher } from "./launcher.js";
import { linuxAccess, macAccess, type Access } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const FILES = ["xdg/config/gh/hosts.yml", "xdg/config/google-chrome/Default/Cookies", "xdg/config/agenc-worker/hot-wallet.json", "xdg/config/opencode/opencode.json", "xdg/config/nvim/init.lua",
  "xdg/data/keyrings/login.keyring", "xdg/data/opencode/auth.json", "xdg/data/uv/tools/x", "xdg/state/zsh/history", "xdg/cache/mozilla/x", "xdg/cache/pip/x",
  "keys/gnupg/private-keys-v1.d/x.key", "keys/pass/x.gpg", "keys/kube/one", "keys/kube/two", "keys/aws-credentials", "work/claude/.credentials.json", "work/codex/auth.json", "work/gemini/.gemini/oauth_creds.json",
  "project/kubeconfig", "project/readme"];

function home() {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "wall-moved-")));
  cleanup.push(at);
  for (const file of FILES) { mkdirSync(dirname(join(at, file)), { recursive: true }); writeFileSync(join(at, file), "FIXTURE\n"); }
  const env = { PATH: "/usr/bin:/bin", HOME: at, XDG_CONFIG_HOME: join(at, "xdg/config"), XDG_DATA_HOME: join(at, "xdg/data"), XDG_STATE_HOME: join(at, "xdg/state"), XDG_CACHE_HOME: join(at, "xdg/cache"),
    GNUPGHOME: join(at, "keys/gnupg"), PASSWORD_STORE_DIR: join(at, "keys/pass"), KUBECONFIG: `${join(at, "keys/kube/one")}:${join(at, "keys/kube/two")}:${join(at, "project/kubeconfig")}`,
    AWS_SHARED_CREDENTIALS_FILE: join(at, "keys/aws-credentials"), CLAUDE_CONFIG_DIR: join(at, "work/claude"), CODEX_HOME: join(at, "work/codex"), GEMINI_CLI_HOME: join(at, "work/gemini") };
  return { at, env, project: join(at, "project") };
}

/** What each file is in the walls the launcher itself starts a chat in. */
async function started(h: ReturnType<typeof home>, harness: HarnessId, env: NodeJS.ProcessEnv = h.env): Promise<(file: string) => { mac: Access; linux: Access }> {
  const walls: { profile?: string; args?: readonly string[] } = {};
  for (const platform of ["darwin", "linux"] as const) {
    const launcher = new OutsideAgentLauncher({
      marketOnlyBinding: () => ({ socketPath: join(h.at, "control", "control.sock"), endpoint: "http://127.0.0.1:43117/mcp", token: "ab".repeat(32), revoke: () => {} }),
      spawnPiped: (_file, args) => { if (platform === "darwin") walls.profile = readFileSync(args[1]!, "utf8"); else walls.args = args; return new FakeProcess(); },
      harnessConnection: () => async () => { throw new Error("not used"); }, startProgram: () => { throw new Error("not used"); },
      detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: `/usr/bin/${HARNESSES[id].binary}`, version: "2.1.321" }),
      bridge: () => ({ command: "/opt/AgenC/agenc", args: ["/opt/AgenC/market-bridge.mjs"], env: {} }), instructions: "i",
      baseEnv: () => ({ PATH: "/usr/bin:/bin", HOME: h.at }), placeEnv: () => env, home: h.at, userDataPath: join(h.at, "ud"), walletSocketDir: join(h.at, "wallet"),
      tmpRoot: realpathSync(tmpdir()), platform, uid: process.getuid?.() ?? 0, confinementToolForTests: () => ({ ok: true, tool: "/usr/bin/true" }),
    });
    await launcher.spawnChat({ harness, cwd: h.project });
    launcher.dispose();
  }
  return file => ({ mac: macAccess(walls.profile!, join(h.at, file)), linux: linuxAccess(walls.args!, join(h.at, file)) });
}
const closed = { mac: "none", linux: "none" };

describe("private places the person's variables put elsewhere", () => {
  it("are closed there to every agent, and what is not private beside them stays", async () => {
    const h = home();
    const access = await started(h, "pi");
    for (const file of FILES.slice(0, 4).concat("xdg/data/keyrings/login.keyring", "xdg/data/opencode/auth.json", "xdg/state/zsh/history", "xdg/cache/mozilla/x", "keys/gnupg/private-keys-v1.d/x.key",
      "keys/pass/x.gpg", "keys/kube/one", "keys/kube/two", "keys/aws-credentials", "work/claude/.credentials.json", "work/codex/auth.json", "work/gemini/.gemini/oauth_creds.json")) {
      expect([file, access(file)]).toEqual([file, closed]);
    }
    for (const file of ["xdg/config/nvim/init.lua", "xdg/data/uv/tools/x", "xdg/cache/pip/x"]) expect([file, access(file)]).toEqual([file, { mac: "read", linux: "read" }]);
    // A file the project holds is the project's, though a variable names it.
    for (const file of ["project/kubeconfig", "project/readme"]) expect([file, access(file)]).toEqual([file, { mac: "write", linux: "write" }]);
  });

  it("stay an agent's own where its docs name the variable, or the folder is its own", async () => {
    const h = home();
    const claude = await started(h, "claude-code");
    // Claude Code's docs name its own folder and the AWS files its Bedrock sign-in reads.
    for (const file of ["work/claude/.credentials.json", "keys/aws-credentials"]) expect([file, claude(file)]).toEqual([file, { mac: "write", linux: "write" }]);
    for (const file of ["work/codex/auth.json", "xdg/data/opencode/auth.json", "keys/gnupg/private-keys-v1.d/x.key"]) expect([file, claude(file)]).toEqual([file, closed]);
    const opencode = await started(h, "opencode");
    expect(opencode("xdg/data/opencode/auth.json")).not.toEqual(closed);
    expect(opencode("work/claude/.credentials.json")).toEqual(closed);
    expect((await started(h, "codex"))("work/codex/auth.json")).not.toEqual(closed);
  });

  it("are only whole paths, and never one that holds the project or the home folder", () => {
    const h = home();
    const folders = { home: h.at, cwd: h.project };
    expect(movedPlaces({ XDG_CONFIG_HOME: "relative", GNUPGHOME: "", KUBECONFIG: "a:b" }, "codex", folders)).toEqual([]);
    expect(movedPlaces({ GNUPGHOME: h.at, PASSWORD_STORE_DIR: dirname(h.at), DOCKER_CONFIG: h.project, HISTFILE: "/" }, "codex", folders)).toEqual([]);
    // No history, no netrc: the device they name stays, or no program of the agent's could throw anything away.
    expect(movedPlaces({ HISTFILE: "/dev/null", NETRC: "/dev/null", npm_config_userconfig: "/dev/null" }, "codex", folders)).toEqual([]);
    // The home folder opened as the project: a private place in it is closed as anywhere else.
    expect(movedPlaces({ GNUPGHOME: join(h.at, "keys/gnupg") }, "codex", { home: h.at, cwd: h.at })).toEqual([join(h.at, "keys/gnupg")]);
    // The usual folders named by the variables change nothing.
    const plan: Pick<ConfinementPlan, "home" | "cwd"> = folders;
    expect(movedPlaces({ XDG_CONFIG_HOME: join(h.at, ".config") }, "codex", plan)).toContain(join(h.at, ".config", "gh"));
  });
});
