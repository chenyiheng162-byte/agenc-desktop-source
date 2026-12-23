import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } }));
import { ClaudeEngine, PROJECT_SETTINGS_OFF_NOTICE } from "./chat/claudeEngine.js";
import type { OutsideChatHost } from "./chat/chatHost.js";
import type { OutsideAgentEvent } from "./chat/engine.js";
import { FakeProcess } from "./chat/fakeProcess.js";
import * as confinement from "./confinement.js";
import { chatArgs, HARNESSES } from "./harnesses.js";
import { OutsideAgentLauncher } from "./launcher.js";
import { registerOutsideAgentsIpc, OUTSIDE_CHAT_CREATE_CHANNEL } from "./outsideAgentsIpc.js";
import { ClaudeProjectSettings, projectSettingsQuestion } from "./projectSettings.js";

let root: string;
let home: string;
let storePath: string;
const settings = () => new ClaudeProjectSettings({ home, storePath });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });

/** A folder in the home folder, a git project unless told otherwise, with these files. */
function folder(name: string, files: readonly string[] = [], repository = true): string {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  if (repository) mkdirSync(join(dir, ".git"), { recursive: true });
  for (const file of files) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), "{}\n"); }
  return dir;
}
/** Claude Code's own answers. */
function claudeAnswers(projects: Record<string, unknown>): void {
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects }));
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "project-settings-")));
  home = join(root, "home");
  storePath = join(root, "desktop", "claude-projects.json");
  mkdirSync(join(home, ".claude"), { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("what a project brings for Claude Code", () => {
  it("is a .claude folder or a .mcp.json, in the folder or above it in the same project", () => {
    expect(settings().read(folder("plain", ["CLAUDE.md"]))).toMatchObject({ own: false, servers: false, trusted: false });
    expect(settings().read(folder("hooks", [".claude/settings.json"]))).toMatchObject({ own: true, servers: false, trusted: false });
    expect(settings().read(folder("agents", [".claude/agents/reviewer.md"]))).toMatchObject({ own: true });
    expect(settings().read(folder("servers", [".mcp.json"]))).toMatchObject({ own: true, servers: true });
    const top = folder("deep", [".claude/settings.json"]);
    mkdirSync(join(top, "packages", "web"), { recursive: true });
    expect(settings().read(join(top, "packages", "web"))).toMatchObject({ own: true, project: top });
  });

  it("leaves out the person's own settings in the home folder", () => {
    mkdirSync(join(home, ".git"));
    expect(settings().read(home)).toMatchObject({ own: false });
    expect(settings().read(folder("notes", [], false))).toMatchObject({ own: false, project: join(home, "notes") });
  });
});

describe("the person's yes", () => {
  it("is kept for the project, its folders and its linked worktrees, and for no other project", () => {
    const dir = join(home, "work");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), "{}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
    const tree = join(root, "worktrees", "chat");
    git(dir, "worktree", "add", "-q", tree);
    settings().allow(tree);
    expect(settings().read(dir)).toMatchObject({ project: dir, trusted: true });
    expect(settings().read(tree)).toMatchObject({ project: dir, trusted: true });
    expect(settings().read(join(dir, ".claude"))).toMatchObject({ trusted: true });
    expect(settings().read(folder("other", [".claude/settings.json"]))).toMatchObject({ trusted: false });
    expect(settings().read(folder("work/vendor", [".claude/settings.json"]))).toMatchObject({ project: join(dir, "vendor"), trusted: false });
    expect(statSync(storePath).mode & 0o777).toBe(0o600);
  });

  it("does not come from a .git file that only names another project's repository", () => {
    const known = folder("known", [".claude/settings.json"]);
    mkdirSync(join(known, ".git", "worktrees", "a"), { recursive: true });
    writeFileSync(join(known, ".git", "worktrees", "a", "gitdir"), `${join(root, "elsewhere", ".git")}\n`);
    writeFileSync(join(known, ".git", "worktrees", "a", "commondir"), "../..\n");
    settings().allow(known);
    const copy = folder("copy", [".claude/settings.json"], false);
    writeFileSync(join(copy, ".git"), `gitdir: ${join(known, ".git", "worktrees", "a")}\n`);
    expect(settings().read(copy)).toMatchObject({ project: copy, trusted: false });
  });

  it("given in Claude Code itself counts, for the folder and the ones below it", () => {
    const dir = folder("code/project", [".claude/settings.json"]);
    claudeAnswers({ [dir]: { hasTrustDialogAccepted: false } });
    expect(settings().read(dir).trusted).toBe(false);
    claudeAnswers({ [join(home, "code")]: { hasTrustDialogAccepted: true } });
    expect(settings().read(dir).trusted).toBe(true);
    writeFileSync(join(home, ".claude.json"), "not json");
    expect(settings().read(dir).trusted).toBe(false);
  });

  it("is taken once for the folders Claude Code already ran in", () => {
    const [used, later] = [folder("used", [".claude/settings.json"]), folder("later", [".claude/settings.json"])];
    settings().adopt([used, join(home, "gone")]);
    settings().adopt([later]);
    expect(settings().read(used).trusted).toBe(true);
    expect(settings().read(later).trusted).toBe(false);
  });
});

describe("a Claude Code launch", () => {
  function launch(cwd: string) {
    const started: (readonly string[])[] = [];
    const launcher = new OutsideAgentLauncher({
      marketOnlyBinding: () => ({ socketPath: join(root, "control.sock"), endpoint: "http://127.0.0.1:1/mcp", token: "ab".repeat(32), revoke: () => {} }),
      harnessConnection: () => async () => { throw new Error("not used"); },
      startProgram: () => { throw new Error("not used"); },
      spawnPiped: (_file, args) => { started.push(args); return new FakeProcess(); },
      detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: "/usr/bin/claude", version: "1" }),
      bridge: () => ({ command: "/opt/bridge", args: [], env: {} }), instructions: "i", baseEnv: () => ({ PATH: "/bin", HOME: home }),
      home, userDataPath: join(root, "desktop"), walletSocketDir: join(root, "wallet"), tmpRoot: root, unconfinedForTests: true,
      projectSettings: settings(),
    });
    return launcher.spawnChat({ harness: "claude-code", cwd }).then(chat => { launcher.dispose(); return { off: chat.projectSettingsOff, args: started[0]! }; });
  }

  it("reads only the person's settings until they said yes to the project's", async () => {
    const dir = folder("hooks", [".claude/settings.json"]);
    const before = await launch(dir);
    expect(before.off).toBe(true);
    expect(before.args.slice(before.args.indexOf("--setting-sources"))).toEqual(["--setting-sources", "user"]);
    settings().allow(dir);
    const after = await launch(dir);
    expect(after.off).toBeUndefined();
    expect(after.args).not.toContain("--setting-sources");
  });

  it("also leaves out the project's MCP servers, and changes nothing where the project brings none", async () => {
    expect((await launch(folder("servers", [".mcp.json"]))).args.slice(-3)).toEqual(["--setting-sources", "user", "--strict-mcp-config"]);
    const plain = await launch(folder("plain", ["CLAUDE.md"]));
    expect(plain.off).toBeUndefined();
    expect(plain.args.join(" ")).not.toMatch(/--setting-sources|--strict-mcp-config/);
    expect(chatArgs("codex", { withoutProject: "servers" })).toEqual(["app-server"]);
  });
});

describe("a chat without the project's settings", () => {
  it("says so once", async () => {
    const events: OutsideAgentEvent[] = [];
    const process = new FakeProcess();
    const engine = new ClaudeEngine({ spawn: async () => ({ process, marketServerName: "agenc_market_0011223344556677", projectSettingsOff: true }) });
    engine.onEvent(event => events.push(event));
    for (let i = 0; i < 2; i += 1) {
      await engine.send("hello");
      process.emit({ type: "result", subtype: "success", is_error: false, result: "hi", session_id: "11111111-2222-3333-4444-555555555555" });
    }
    expect(events.filter(event => event.type === "notice")).toEqual([{ type: "notice", text: PROJECT_SETTINGS_OFF_NOTICE }]);
  });
});

describe("a new Claude Code chat", () => {
  it("asks about a project's settings before it starts, once for the project", async () => {
    const available = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: true, tool: "bubblewrap" });
    try {
      const create = vi.fn(() => ({}));
      let answer: "use" | "without" | "cancel" = "cancel";
      const ask = vi.fn(async () => answer);
      registerOutsideAgentsIpc({ detect: async id => ({ id, label: id, installed: true, path: "/usr/bin/x", version: null }), trustedWindow: () => 7,
        launcher: { unavailable: () => undefined, projectSettings: settings() } as unknown as OutsideAgentLauncher,
        chats: { create } as unknown as OutsideChatHost, askProjectSettings: ask });
      const start = (cwd: string, harness = "claude-code") => handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!({}, { harness, cwd });
      const dir = folder("hooks", [".claude/settings.json"]);
      expect(await start(dir)).toEqual({ ok: false, message: "No chat was started." });
      expect(ask).toHaveBeenCalledWith(7, dir);
      expect(create).not.toHaveBeenCalled();
      answer = "without";
      expect(await start(dir)).toMatchObject({ ok: true });
      expect(settings().read(dir).trusted).toBe(false);
      answer = "use";
      expect(await start(dir)).toMatchObject({ ok: true });
      expect(settings().read(dir).trusted).toBe(true);
      expect(ask).toHaveBeenCalledTimes(3);
      await start(dir);
      await start(folder("plain", ["CLAUDE.md"]));
      await start(folder("second", [".claude/settings.json"]), "codex");
      expect(ask).toHaveBeenCalledTimes(3);
      expect(create).toHaveBeenCalledTimes(5);
    } finally { available.mockRestore(); }
  });

  it("words the question with the safe answer first", () => {
    const question = projectSettingsQuestion("/home/p/shop");
    expect(question.buttons[question.defaultId]).toBe("Start without them");
    expect(question.buttons[question.cancelId]).toBe("Cancel");
    expect(question.detail).toContain("shop brings settings for Claude Code.");
    expect(`${question.message} ${question.detail}`).not.toMatch(/—|\breal\b/);
  });
});
