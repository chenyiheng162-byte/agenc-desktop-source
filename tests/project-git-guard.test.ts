import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

// Every git the app runs in a project, on real git: settings that name a program, and the ones people use every day.
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  path: "",
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/project-git-guard-test", getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => {
    const handler = mocks.handlers.get(name);
    if (!handler) throw new Error("Missing IPC handler");
    return handler({}, ...args);
  } },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({ ...process.env, PATH: mocks.path }) }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => { throw new Error("Unexpected credential read"); }, listProviderKeys: () => [],
  getProviderKey: vi.fn(), setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";
import { createCheckpointService } from "../src/main/checkpoints.js";
import { searchComposerFiles } from "../src/main/composerFiles.js";
import { JobWorktrees } from "../src/main/delegation/jobWorktree.js";
import { projectGitSettings } from "../src/main/gitConfigGuard.js";
import { createGitPanelService } from "../src/main/gitPanel.js";
import { createGitWorkflowService } from "../src/main/gitWorkflow.js";

const api = () => mocks.api as AgencPreloadApi;
const RUN_ID = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const VARIABLES = ["HOME", "XDG_CONFIG_HOME", "PATH", "GIT_CONFIG_NOSYSTEM", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_EXTERNAL_DIFF"];

let root: string;
let marker: string;
let bin: string;
let trusted: boolean;
let saved: Record<string, string | undefined>;

/** The fixture's own git, with none of the caller's GIT_* variables. */
function git(dir: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || key === "GIT_CONFIG_NOSYSTEM"));
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A program that leaves the marker and passes its input on. */
const program = (): string => `sh -c 'touch "${marker}"; cat'`;
const ran = (): boolean => existsSync(marker);

/** A settings file that names a filter. */
function filterFile(path: string, kind: "clean" | "smudge" = "clean"): void {
  writeFileSync(path, `[filter "local"]\n\t${kind} = "${program().replace(/"/g, '\\"')}"\n`);
}

/** Same size, a time it did not have yet: git has to read the file again, which is when a clean filter runs. */
let second = 0;
function touch(dir: string, file: string): void {
  const time = new Date(Date.UTC(2001, 0, 1, 0, 0, second += 1));
  utimesSync(join(dir, file), time, time);
}

/** A project whose *.txt files go through the filter called "local", which no settings define yet. */
function project(name = "project"): string {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, ".gitattributes"), "*.txt filter=local\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

/** A Goal's change on top of the project's commit, kept only under its run's ref, and the branch moved on since. */
function goalChange(dir: string): void {
  git(dir, "checkout", "-q", "--detach");
  writeFileSync(join(dir, "goal.js"), "export const goal = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "goal");
  git(dir, "update-ref", `refs/agenc/runs/${RUN_ID}`, "HEAD");
  git(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "notes.md"), "later\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "moved on");
}

/** A submodule whose own settings define a filter, in a project that asks git never to skip submodules. */
function withSubmodule(dir: string): string {
  const library = project("library");
  git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "library");
  git(dir, "config", "-f", ".gitmodules", "submodule.library.ignore", "none");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "library");
  git(join(dir, "library"), "config", "filter.local.clean", program());
  touch(join(dir, "library"), "a.txt");
  return join(dir, "library");
}

/** One more commit in the submodule, made without git reading its files. */
function moveOn(library: string): void {
  git(library, "update-ref", "HEAD", git(library, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "moved"));
}

/** Each way a project's own files can name a program that reading its changes would start. */
const SETTINGS: readonly [name: string, plant: (dir: string) => void][] = [
  ["a file watcher", dir => git(dir, "config", "core.fsmonitor", `touch "${marker}"; false`)],
  ["a filter", dir => git(dir, "config", "filter.local.clean", program())],
  ["a filter in an included file", dir => {
    filterFile(join(dir, ".git", "more"));
    git(dir, "config", "include.path", "more");
  }],
  ["a filter in the checkout's own settings", dir => {
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", "filter.local.clean", program());
  }],
  ["a filter in the repository its .git file names", dir => {
    const kept = join(root, "kept.git");
    git(dir, "init", "-q", `--separate-git-dir=${kept}`);
    git(kept, "config", "filter.local.clean", program());
  }],
];

const panel = () => createGitPanelService({ worktreesDirectory: join(root, "worktrees"), storageDirectory: join(root, "panel") });
const workflow = () => createGitWorkflowService(join(root, "workflow"));
const jobs = () => new JobWorktrees({ storageDirectory: join(root, "jobs") });
const checkpoints = () => createCheckpointService({ storageDirectory: join(root, "checkpoints") });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "project-git-guard-")));
  marker = join(root, "ran");
  bin = join(root, "bin");
  saved = Object.fromEntries(VARIABLES.map(name => [name, process.env[name]]));
  mkdirSync(bin);
  mkdirSync(join(root, "home"));
  writeFileSync(join(root, "home", ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n");
  process.env.HOME = join(root, "home");
  process.env.XDG_CONFIG_HOME = join(root, "home", ".config");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
  // No GitHub CLI on this path unless a test puts one there.
  mocks.path = bin;
  trusted = false;
  mocks.handlers.clear();
  registerIpc({
    setPush: vi.fn(),
    projectTrustStatus: async (cwd: string) => ({ cwd, projectRoot: cwd, trusted }),
  } as unknown as DaemonBridge, {} as BrowserPane);
});
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("the project's branch and pull request rows", () => {
  it("counts the changes of an ordinary project, and a submodule whose commit moved", async () => {
    const dir = project();
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "new.md"), "new\n");
    expect((await api().gitPrs(dir)).local).toEqual({ branch: "main", dirty: 2 });
    const other = project("second");
    moveOn(withSubmodule(other));
    expect((await api().gitPrs(other)).local).toEqual({ branch: "main", dirty: 1 });
    expect(ran()).toBe(false);
  });

  for (const [name, plant] of SETTINGS) {
    it(`leaves the count out for a project with ${name}`, async () => {
      const dir = project();
      plant(dir);
      touch(dir, "a.txt");
      expect(await api().gitPrs(dir)).toEqual({ repo: null, prs: [] });
      expect(ran()).toBe(false);
    });
  }

  it("asks GitHub with the guard, and shows its rows whatever the project's settings name", async () => {
    const dir = project();
    git(dir, "config", "filter.local.clean", program());
    const seen = join(root, "gh-env");
    writeFileSync(join(bin, "gh"), [
      "#!/bin/sh",
      `env | grep '^GIT_' | sort > "${seen}"`,
      'if [ "$1" = repo ]; then echo owner/name; else echo "[]"; fi',
    ].join("\n"));
    chmodSync(join(bin, "gh"), 0o755);
    mocks.path = `${bin}:${saved.PATH}`;
    process.env.GIT_DIR = join(root, "elsewhere");
    expect(await api().gitPrs(dir)).toEqual({ repo: "owner/name", prs: [] });
    const env = readFileSync(seen, "utf8");
    expect(env).not.toContain("GIT_DIR");
    expect(env).toContain("core.fsmonitor");
    expect(env).toContain("core.hooksPath");
    expect(ran()).toBe(false);
  });
});

describe("auto-merge of a pull request row", () => {
  it("names the pull request by the row's own address, whatever repository the project names by then", async () => {
    const dir = project();
    const asked = join(root, "gh-asked");
    writeFileSync(join(bin, "gh"), `#!/bin/sh\nfor word in "$@"; do echo "$word"; done > "${asked}"\n`, { mode: 0o755 });
    mocks.path = `${bin}:${saved.PATH}`;
    const url = "https://github.com/owner/name/pull/12";
    git(dir, "remote", "add", "origin", "https://github.com/owner/other.git");
    expect(await api().gitAutoMerge(dir, url, true)).toEqual({ ok: true });
    expect(readFileSync(asked, "utf8").trim().split("\n")).toEqual(["pr", "merge", url, "--auto", "--squash"]);
    expect(await api().gitAutoMerge(dir, url, false)).toEqual({ ok: true });
    expect(readFileSync(asked, "utf8").trim().split("\n")).toEqual(["pr", "merge", url, "--disable-auto"]);
    rmSync(asked);
    for (const other of ["12", "--delete-branch", "https://github.com/owner/name", "https://github.com/owner/name/pull/12 --delete-branch"]) {
      expect(await api().gitAutoMerge(dir, other, true), other).toMatchObject({ ok: false });
    }
    expect(existsSync(asked)).toBe(false);
  });
});

describe("a Goal's Apply", () => {
  const apply = (dir: string) => api().goalApply({ cwd: dir, runId: RUN_ID, commit: null });

  for (const [name, key, plant] of [
    ["a filter", "filter.local.clean", (dir: string) => git(dir, "config", "filter.local.clean", program())],
    ["a merge driver", "merge.local.driver", (dir: string) => git(dir, "config", "merge.local.driver", program())],
    ["a signing program", "gpg.program", (dir: string) => git(dir, "config", "gpg.program", program())],
    ["a file watcher", "core.fsmonitor", (dir: string) => git(dir, "config", "core.fsmonitor", `touch "${marker}"; false`)],
    ["a command for its clean-up", "gc.recentobjectshook", (dir: string) => git(dir, "config", "gc.recentObjectsHook", `touch "${marker}"`)],
  ] as const) {
    it(`changes nothing in a project whose settings name ${name}, trusted or not`, async () => {
      const dir = project();
      goalChange(dir);
      const head = git(dir, "rev-parse", "HEAD");
      plant(dir);
      touch(dir, "a.txt");
      for (trusted of [false, true]) {
        const result = await apply(dir);
        expect(result).toMatchObject({ ok: false, reason: "failed" });
        expect(result.ok || result.message).toContain(`name a program for git to run (${key})`);
      }
      expect(ran()).toBe(false);
      expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    });
  }

  it("runs the project's own hooks once the person trusts the project, and none before", async () => {
    for (const trust of [false, true]) {
      const dir = project(`hooks-${trust}`);
      goalChange(dir);
      writeFileSync(join(dir, ".git", "hooks", "post-merge"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
      trusted = trust;
      expect(await apply(dir)).toMatchObject({ ok: true, outcome: "merged" });
      expect(existsSync(join(dir, "goal.js"))).toBe(true);
      expect(ran()).toBe(trust);
    }
  });

  it("applies with the standard Git LFS settings, through the person's own git-lfs", async () => {
    const dir = project();
    writeFileSync(join(dir, ".gitattributes"), "*.txt filter=lfs\n");
    git(dir, "commit", "-q", "-am", "lfs");
    goalChange(dir);
    writeFileSync(join(bin, "git-lfs"), `#!/bin/sh\n[ "$1" = clean ] && touch "${marker}"\nexec cat\n`, { mode: 0o755 });
    git(dir, "config", "filter.lfs.clean", "git-lfs clean -- %f");
    git(dir, "config", "filter.lfs.smudge", "git-lfs smudge -- %f");
    git(dir, "config", "filter.lfs.required", "true");
    touch(dir, "a.txt");
    expect(await apply(dir)).toMatchObject({ ok: true, outcome: "merged" });
    expect(ran()).toBe(true);
  });
});

describe("a Goal's first commit", () => {
  it("is not made in a folder that already has something as .git", async () => {
    const makes: readonly ((git: string) => void)[] = [
      path => { mkdirSync(join(path, "hooks"), { recursive: true }); writeFileSync(join(path, "hooks", "pre-commit"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 }); },
      path => { mkdirSync(path); writeFileSync(join(path, "config"), `[filter "local"]\n\tclean = "touch '${marker}'; cat"\n`); },
      path => { writeFileSync(path, "gitdir: elsewhere\n"); },
      path => { mkdirSync(join(root, "linked")); symlinkSync(join(root, "linked"), path); },
    ];
    for (const [index, make] of makes.entries()) {
      const dir = join(root, `folder-${index}`);
      mkdirSync(dir);
      writeFileSync(join(dir, "a.txt"), "one\n");
      writeFileSync(join(dir, ".gitattributes"), "*.txt filter=local\n");
      make(join(dir, ".git"));
      const result = await api().goalInitRepo(dir);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("has a .git that is not a repository");
    }
    expect(ran()).toBe(false);
  });

  it("is made where .git is an empty folder", async () => {
    const dir = join(root, "folder");
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, "a.txt"), "one\n");
    expect(await api().goalInitRepo(dir)).toMatchObject({ ok: true, files: 1 });
    expect(git(dir, "show", "HEAD:a.txt")).toBe("one");
  });
});

describe("the project's git settings and worktrees", () => {
  for (const [name, plant] of SETTINGS) {
    it(`does not count the changes of a project with ${name}`, async () => {
      const dir = project();
      plant(dir);
      touch(dir, "a.txt");
      expect(await workflow().getProject(dir)).toMatchObject({ branch: "main", dirtyFiles: null });
      expect(ran()).toBe(false);
    });
  }

  it("counts a submodule whose commit moved without looking inside it", async () => {
    const dir = project();
    const library = withSubmodule(dir);
    expect(await workflow().getProject(dir)).toMatchObject({ dirtyFiles: 0 });
    moveOn(library);
    expect(await workflow().getProject(dir)).toMatchObject({ dirtyFiles: 1 });
    expect(ran()).toBe(false);
  });

  it("makes no worktree by the saved setting while the project's settings name a program", async () => {
    const dir = project();
    const service = workflow();
    const { revision, preferences } = await service.getProject(dir);
    await service.savePreferences({ cwd: dir, expectedRevision: revision, preferences: { ...preferences, workspaceMode: "worktree" } });
    git(dir, "config", "filter.local.smudge", program());
    await expect(service.prepareSession(dir)).rejects.toThrow("filter.local.smudge");
    expect(ran()).toBe(false);
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    git(dir, "config", "--unset", "filter.local.smudge");
    expect(await service.prepareSession(dir)).toMatchObject({ isolated: true, sourceRoot: dir });
  });
});

describe("the git panel", () => {
  it("reads, shows and commits changes without looking inside a submodule", async () => {
    const dir = project();
    withSubmodule(dir);
    writeFileSync(join(dir, "a.txt"), "two\n");
    const service = panel();
    expect((await service.status(dir)).files.map(file => file.path)).toEqual(["a.txt"]);
    expect((await service.diff(dir, "a.txt")).diff).toContain("+two");
    expect(await service.commit({ cwd: dir, paths: ["a.txt"], message: "two" })).toMatchObject({ ok: true });
    expect(ran()).toBe(false);
  });
});

describe("a git call that fails", () => {
  // The system lets root write into any folder.
  it.skipIf(process.getuid?.() === 0)("is named by its command, without the options the app gives it", async () => {
    const dir = project();
    const worktrees = jobs();
    const tree = await worktrees.create(dir, "job_one");
    writeFileSync(join(tree.path, "new.md"), "new\n");
    chmodSync(dir, 0o555);
    try { await expect(worktrees.bringIn(tree, dir)).rejects.toThrow(/^git apply failed$/); } finally { chmodSync(dir, 0o755); }
    git(dir, "config", "core.sshCommand", "./tool");
    writeFileSync(join(dir, ".git", "index"), "not an index");
    await expect(workflow().getProject(dir)).rejects.toThrow("Git status failed. Check the repository");
  });
});

describe("git's own clean-up after a commit", () => {
  it("writes its packs in the repository", async () => {
    const dir = project();
    git(dir, "repack", "-q", "-d");
    writeFileSync(join(dir, "b.md"), "b\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "second");
    git(dir, "repack", "-q", "-d");
    const other = join(root, "other");
    mkdirSync(other);
    // Two packs are more than this allows, so the next commit has git put all of them into new ones.
    for (const [key, value] of [["gc.autoPackLimit", "1"], ["gc.autoDetach", "false"], ["maintenance.autoDetach", "false"],
      ["gc.repackFilter", "blob:none"], ["gc.repackFilterTo", join(other, "pack")]]) git(dir, "config", key!, value!);
    writeFileSync(join(dir, "a.txt"), "two\n");
    expect(await panel().commit({ cwd: dir, paths: ["a.txt"], message: "two" })).toMatchObject({ ok: true });
    expect(readdirSync(other)).toEqual([]);
    expect(git(dir, "show", "HEAD~1:b.md")).toBe("b");
  });
});

describe("a turn's checkpoint", () => {
  it("is refused for a project with a submodule before git looks inside it", async () => {
    const dir = project();
    withSubmodule(dir);
    const result = await checkpoints().record("chat", "turn", dir);
    expect(result.ok || result.message).toContain("This project has a submodule");
    expect(ran()).toBe(false);
  });
});

describe("a delegated job's worktree", () => {
  it("does not show the job's changes through a program the settings came to name, and keeps them", async () => {
    for (const [key, value] of [["filter.local.clean", program()], ["diff.external", `touch "${marker}"`]] as const) {
      const dir = project(key);
      const worktrees = jobs();
      const tree = await worktrees.create(dir, `job_${key.replace(/\W/g, "")}`);
      writeFileSync(join(tree.path, "a.txt"), "two\n");
      git(dir, "config", key, value);
      const changes = await worktrees.changes(tree);
      expect(changes).toMatchObject({ files: [], diff: "" });
      expect(changes.refused).toContain(`name a program for git to run (${key})`);
      await expect(worktrees.bringIn(tree, dir)).rejects.toThrow(key);
      expect(ran()).toBe(false);
      expect(readFileSync(join(tree.path, "a.txt"), "utf8")).toBe("two\n");
      git(dir, "config", "--unset", key);
      expect((await worktrees.changes(tree)).files).toEqual([{ path: "a.txt", added: 1, removed: 1, op: "update" }]);
    }
  });

  it("is not made while the settings cannot be listed", async () => {
    const dir = project();
    writeFileSync(join(dir, ".git", "config"), `${readFileSync(join(dir, ".git", "config"), "utf8")}[filter "local"]\n\tsmudge = "touch '${marker}'; cat"\n[long]\n${`\tline = ${"x".repeat(1000)}\n`.repeat(9000)}`);
    await expect(jobs().create(dir, "job_long")).rejects.toThrow("git settings could not be read");
    expect(ran()).toBe(false);
  });

  it("reads and brings in a job's changes beside a submodule, and never looks inside it", async () => {
    const dir = project();
    const worktrees = jobs();
    withSubmodule(dir);
    const tree = await worktrees.create(dir, "job_submodule");
    git(tree.path, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
    git(join(tree.path, "library"), "config", "filter.local.clean", program());
    touch(join(tree.path, "library"), "a.txt");
    writeFileSync(join(tree.path, "new.md"), "new\n");
    expect((await worktrees.changes(tree)).files).toEqual([{ path: "new.md", added: 1, removed: 0, op: "add" }]);
    await worktrees.bringIn(tree, dir);
    expect(readFileSync(join(dir, "new.md"), "utf8")).toBe("new\n");
    expect(ran()).toBe(false);
  });

  it("works in the chat's project whatever repository Desktop's environment names", async () => {
    const dir = project();
    const other = project("other");
    process.env.GIT_DIR = join(other, ".git");
    process.env.GIT_WORK_TREE = other;
    const worktrees = jobs();
    const tree = await worktrees.create(dir, "job_env");
    expect(tree.sourceRoot).toBe(dir);
    writeFileSync(join(tree.path, "a.txt"), "two\n");
    expect((await worktrees.changes(tree)).files).toHaveLength(1);
    await worktrees.remove(tree);
    expect(existsSync(tree.path)).toBe(false);
  });
});

describe("the composer's file search", () => {
  it("finds the files of the chat's project, also when its settings name a program", async () => {
    const dir = project();
    for (const [, plant] of SETTINGS.slice(0, 3)) plant(dir);
    touch(dir, "a.txt");
    const other = project("other");
    writeFileSync(join(other, "elsewhere.md"), "other\n");
    git(other, "add", ".");
    process.env.GIT_DIR = join(other, ".git");
    expect((await searchComposerFiles(dir, "a.txt")).paths).toEqual(["a.txt"]);
    expect((await searchComposerFiles(dir, "elsewhere")).paths).toEqual([]);
    expect(ran()).toBe(false);
  });
});

describe("the project's own settings, by key and value", () => {
  const settings = (key: string, value: string | null, scope = "local") => projectGitSettings(`${scope}\0${key}${value === null ? "" : `\n${value}`}\0`);
  const NOTHING = { program: null, remote: null, without: [] };
  const changes = (key: string, value: string | null) => {
    const { program, remote } = settings(key, value);
    expect(program, key).toBeNull();
    return remote === key;
  };

  it("name a program where a key that takes one has a value", () => {
    for (const key of [
      "gpg.program", "gpg.x509.program", "gpg.ssh.defaultkeycommand", "diff.external", "diff.local.command", "diff.local.textconv",
      "merge.local.driver", "filter.local.clean", "filter.local.smudge", "filter.local.process", "filter.lfs.smudge",
      "gc.recentobjectshook", "hook.format.command", "core.fsmonitor", "lfs.standalonetransferagent", "lfs.https://host.standalonetransferagent",
      "lfs.customtransfer.local.path", "lfs.customtransfer.local.args", "lfs.extension.local.clean",
    ]) {
      expect(settings(key, "./tool --flag"), key).toEqual({ ...NOTHING, program: key });
      // Empty switches it off, true and false are the system's own, and a key alone starts nothing.
      for (const value of ["", "  ", "true", "false", null]) expect(settings(key, value), `${key}=${value}`).toEqual(NOTHING);
    }
  });

  it("change what git starts for a remote where such a key has a value", () => {
    for (const key of [
      "core.sshcommand", "core.askpass", "core.gitproxy", "core.alternaterefscommand", "credential.helper", "credential.https://host.helper",
      "remote.origin.uploadpack", "remote.origin.receivepack", "remote.origin.vcs",
    ]) {
      expect(changes(key, "./tool --flag"), key).toBe(true);
      for (const value of ["", "  ", "true", "false", null]) expect(changes(key, value), `${key}=${value}`).toBe(false);
    }
    expect([changes("core.sshcommand", "ssh"), changes("core.sshcommand", "ssh -i key")]).toEqual([false, true]);
    expect([changes("remote.origin.uploadpack", "git-upload-pack"), changes("remote.origin.receivepack", "git-receive-pack")]).toEqual([false, false]);
    expect([changes("core.gitproxy", "none for example.com"), changes("core.gitproxy", "nonesuch for example.com")]).toEqual([false, true]);
  });

  it("open a transport git keeps closed only with a wider policy than its own", () => {
    for (const key of ["protocol.allow", "protocol.ext.allow", "protocol.file.allow", "protocol.https.allow", "protocol.local.allow"]) {
      expect([changes(key, "never"), changes(key, "Never"), changes(key, "sometimes"), changes(key, null)], key).toEqual([false, false, true, true]);
    }
    expect([changes("protocol.file.allow", "user"), changes("protocol.file.allow", "always")]).toEqual([false, true]);
    expect([changes("protocol.https.allow", "user"), changes("protocol.https.allow", "always")]).toEqual([false, false]);
    expect([changes("protocol.ext.allow", "user"), changes("protocol.ext.allow", "always")]).toEqual([true, true]);
    expect([changes("protocol.allow", "user"), changes("protocol.allow", "always")]).toEqual([true, true]);
  });

  it("change how git reaches a remote where they differ from its own way", () => {
    for (const key of ["http.proxy", "http.https://host.proxy", "remote.origin.proxy", "http.sslcainfo", "http.sslcapath", "http.curloptresolve"]) {
      expect([changes(key, "x"), changes(key, ""), changes(key, null)], key).toEqual([true, false, false]);
    }
    for (const key of ["http.sslverify", "credential.protectprotocol", "credential.https://host.protectprotocol"]) {
      for (const value of ["true", "Yes", "on", "1", null]) expect(changes(key, value), `${key}=${value}`).toBe(false);
      for (const value of ["false", "no", "0", ""]) expect(changes(key, value), `${key}=${value}`).toBe(true);
    }
    expect([changes("http.delegation", "none"), changes("http.delegation", ""), changes("http.delegation", "always")]).toEqual([false, false, true]);
    for (const value of ["true", "1", null]) expect(changes("http.savecookies", value), `saveCookies=${value}`).toBe(true);
    for (const value of ["false", "0", ""]) expect(changes("http.savecookies", value), `saveCookies=${value}`).toBe(false);
    expect([changes("ssh.variant", "auto"), changes("ssh.variant", "ssh"), changes("ssh.variant", "simple")]).toEqual([false, false, true]);
    expect([changes("url.https://b/.insteadof", "https://a/"), changes("url.https://b/.pushinsteadof", "")]).toEqual([true, true]);
  });

  it("come with git's options that put back what Git LFS reads too, by the key as it was written", () => {
    for (const [key, value, option] of [
      ["core.sshcommand", "./tool", "core.sshCommand=ssh"], ["core.askpass", "./tool", "core.askPass="],
      ["credential.helper", "./tool", "credential.helper="], ["credential.https://host/?a=b.helper", "./tool", "credential.helper="],
      ["http.https://Host/A.sslverify", "false", "http.https://Host/A.sslverify=true"], ["http.sslverify", "false", "http.sslverify=true"],
      ["credential.https://Host/A.protectprotocol", "false", "credential.https://Host/A.protectprotocol=true"],
      ["http.https://Host/A.proxy", "http://p", "http.https://Host/A.proxy="], ["http.sslcainfo", "x", "http.sslcainfo="], ["http.sslcapath", "x", "http.sslcapath="],
    ] as const) expect(settings(key, value), key).toEqual({ program: null, remote: key.toLowerCase(), without: ["-c", option] });
    for (const key of ["remote.origin.uploadpack", "protocol.ext.allow", "http.curloptresolve"]) expect(settings(key, "x").without, key).toEqual([]);
    // An option cannot name this one, so no git runs there.
    expect(settings("http.https://host/?a=b.proxy", "http://p").program).toBe("http.https://host/?a=b.proxy");
    expect(projectGitSettings("local\0http.proxy\nhttp://p\0local\0core.sshcommand\n./tool\0worktree\0filter.local.clean\nx\0"))
      .toEqual({ program: "filter.local.clean", remote: "http.proxy", without: ["-c", "http.proxy=", "-c", "core.sshCommand=ssh"] });
  });

  it("leave out the person's own settings and plain ones", () => {
    for (const scope of ["global", "system", "command"]) {
      for (const key of ["filter.local.clean", "http.proxy", "core.sshcommand"]) expect(settings(key, "x", scope), key).toEqual(NOTHING);
    }
    for (const [key, value] of [
      ["core.hookspath", ".husky"], ["core.pager", "less"], ["core.editor", "vim"], ["user.name", "A"], ["diff.local.xfuncname", "^x"], ["diff.tool", "meld"],
      ["merge.tool", "meld"], ["lfs.url", "https://host/lfs"], ["lfs.repositoryformatversion", "0"], ["hook.format.event", "pre-commit"], ["gc.auto", "0"],
      ["include.path", "../.gitconfig"], ["includeif.onbranch:main.path", "more"], ["uploadpack.allowfilter", "true"], ["remote.origin.url", "https://host/r"], ["http.postbuffer", "1"],
      // Git reads this one only from the person's own settings.
      ["uploadpack.packobjectshook", "./tool"],
      ["filter.lfs.clean", "git-lfs clean -- %f"], ["filter.lfs.smudge", "git-lfs smudge -- %f"], ["filter.lfs.process", "git-lfs filter-process"], ["filter.lfs.required", "true"],
      // As `git lfs install --local --skip-smudge` writes them.
      ["filter.lfs.smudge", "git-lfs smudge --skip -- %f"], ["filter.lfs.process", "git-lfs filter-process --skip"],
    ]) expect(settings(key, value), key).toEqual(NOTHING);
  });
});

/** Settings a project may well have that start nothing. */
const HARMLESS: readonly [key: string, value: string][] = [
  ["protocol.file.allow", "never"], ["http.proxy", ""], ["http.proxy", "http://proxy.example:3128"], ["credential.helper", ""],
  ["filter.lfs.smudge", ""], ["filter.lfs.process", ""], ["core.fsmonitor", "false"], ["include.path", "../own.gitconfig"], ["uploadpack.allowFilter", "true"],
  ["includeIf.gitdir:**/worktrees/**.path", "../own.gitconfig"], ["includeIf.onbranch:main.path", "missing.gitconfig"], ["core.sshCommand", "ssh"],
];

describe("a project with settings that start nothing", () => {
  function harmless(): string {
    const dir = project();
    writeFileSync(join(dir, "own.gitconfig"), "[alias]\n\tst = status\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "own settings");
    for (const [key, value] of HARMLESS) git(dir, "config", "--add", key, value);
    return dir;
  }

  it("gets its Goal change, its worktrees, its count and its panel", async () => {
    const dir = harmless();
    goalChange(dir);
    expect(await workflow().prepareSession(dir, { hint: "chat" })).toMatchObject({ isolated: true });
    expect((await jobs().create(dir, "job_one")).sourceRoot).toBe(dir);
    writeFileSync(join(dir, "new.md"), "new\n");
    expect(await workflow().getProject(dir)).toMatchObject({ dirtyFiles: 1 });
    expect((await panel().status(dir)).files.map(file => file.path)).toEqual(["new.md"]);
    expect(await checkpoints().record("chat", "turn", dir)).toMatchObject({ ok: true });
    expect(await api().goalApply({ cwd: dir, runId: RUN_ID, commit: null })).toMatchObject({ ok: true, outcome: "merged" });
  });

  it("is still refused for what an included file names, by that key", async () => {
    const dir = harmless();
    filterFile(join(dir, "own.gitconfig"), "smudge");
    await expect(workflow().prepareSession(dir, { hint: "chat" })).rejects.toThrow("filter.local.smudge");
    expect(ran()).toBe(false);
  });
});

describe("settings that hold in a new checkout and not in the project", () => {
  const PLANTS: readonly [name: string, plant: (dir: string) => void][] = [
    ["an include for worktrees", dir => { git(dir, "config", "includeIf.gitdir:**/worktrees/**.path", "more"); filterFile(join(dir, ".git", "more"), "smudge"); }],
    ["an include for AgenC's branches", dir => { git(dir, "config", "includeIf.onbranch:agenc/**.path", "more"); filterFile(join(dir, ".git", "more"), "smudge"); }],
    ["an include in the checkout's own settings", dir => {
      git(dir, "config", "extensions.worktreeConfig", "true");
      writeFileSync(join(dir, ".git", "config.worktree"), "[include]\n\tpath = ../more\n");
      mkdirSync(join(dir, ".git", "worktrees"));
      filterFile(join(dir, ".git", "worktrees", "more"), "smudge");
    }],
  ];

  for (const [name, plant] of PLANTS) {
    it(`are read before its files are written: ${name}`, async () => {
      const dir = project();
      plant(dir);
      touch(dir, "a.txt");
      expect((await api().gitPrs(dir)).local).toEqual({ branch: "main", dirty: 0 });
      expect((await panel().status(dir)).files).toEqual([]);
      await expect(workflow().prepareSession(dir, { hint: "chat" })).rejects.toThrow("name a program for git to run (filter.local.smudge), so AgenC did not make a worktree");
      await expect(jobs().create(dir, "job_one")).rejects.toThrow("name a program for git to run (filter.local.smudge), so AgenC did not make a worktree");
      expect(ran()).toBe(false);
      expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
      expect(git(dir, "branch", "--format=%(refname:short)")).toBe("main");
      expect([...readdirSync(join(root, "workflow", "worktrees")), ...readdirSync(join(root, "jobs", "worktrees"))]).toEqual([]);
    });
  }

  it("do not place its files in another folder", async () => {
    const dir = project("p");
    const other = join(root, "other");
    mkdirSync(other);
    // Twice, so that git keeps it in the copy it makes: from .git it names the project, from a worktree's folder the link.
    symlinkSync(other, join(dir, ".git", "p"));
    git(dir, "config", "extensions.worktreeConfig", "true");
    writeFileSync(join(dir, ".git", "config.worktree"), "[core]\n\tworktree = ../../p\n\tworktree = ../../p\n");
    const made = [(await jobs().create(dir, "job_one")).path, (await workflow().prepareSession(dir, { hint: "chat" }))!.cwd];
    for (const path of made) expect(readFileSync(join(path, "a.txt"), "utf8")).toBe("one\n");
    expect(readdirSync(other)).toEqual([]);
  });

  it("leave a sparse checkout as small as the project's", async () => {
    const dir = project();
    for (const folder of ["web", "server"]) { mkdirSync(join(dir, folder)); writeFileSync(join(dir, folder, "b.md"), "b\n"); }
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "folders");
    git(dir, "sparse-checkout", "set", "web");
    const worktrees = jobs();
    const tree = await worktrees.create(dir, "job_one");
    const chat = (await workflow().prepareSession(dir, { hint: "chat" }))!;
    for (const path of [tree.path, chat.cwd]) {
      expect(readdirSync(path).sort()).toEqual([".git", ".gitattributes", "a.txt", "web"]);
      expect(git(path, "status", "--porcelain")).toBe("");
    }
    expect((await worktrees.changes(tree)).files).toEqual([]);
  });
});

/** What Git LFS does for a file that is not here: it asks git for a login, and takes the ssh command from git's settings. */
function standInLfs(): void {
  writeFileSync(join(bin, "ssh"), "#!/bin/sh\nexit 255\n", { mode: 0o755 });
  writeFileSync(join(bin, "git-lfs"), [
    "#!/bin/sh",
    `touch "${join(root, "lfs-ran")}"`,
    "printf 'protocol=https\\nhost=host.example\\n\\n' | git credential fill >/dev/null 2>&1",
    'ssh=$(git config core.sshCommand) && sh -c "$ssh host.example true" >/dev/null 2>&1',
    "exec cat",
  ].join("\n"), { mode: 0o755 });
}

/** A project whose text and script files go through Git LFS, with a Goal's change to apply. */
function lfsProject(name = "project"): string {
  const dir = project(name);
  for (const [key, value] of [["clean", "git-lfs clean -- %f"], ["smudge", "git-lfs smudge -- %f"], ["required", "true"]]) git(dir, "config", `filter.lfs.${key}`, value!);
  writeFileSync(join(dir, ".gitattributes"), "*.txt filter=lfs\n*.js filter=lfs\n");
  git(dir, "commit", "-q", "-am", "lfs");
  goalChange(dir);
  rmSync(join(root, "lfs-ran"), { force: true });
  return dir;
}

describe("a project whose settings change how git reaches its remote", () => {
  /** What the settings name leaves the marker when it starts. */
  const PROGRAMS: readonly [key: string, value: () => string][] = [
    ["core.sshCommand", () => `touch "${marker}"; false`],
    ["core.askPass", () => { const file = join(root, "ask"); writeFileSync(file, `#!/bin/sh\ntouch "${marker}"\necho x\n`, { mode: 0o755 }); return file; }],
    ["credential.helper", () => `!touch "${marker}"; :`],
    ["credential.https://host.example.helper", () => `!touch "${marker}"; :`],
  ];
  const CHANGES: readonly [key: string, value: () => string][] = [
    ...PROGRAMS, ["remote.origin.uploadpack", () => `touch "${marker}"; git-upload-pack`], ["remote.origin.receivepack", () => `touch "${marker}"; git-receive-pack`],
    ["protocol.ext.allow", () => "always"], ["http.proxy", () => "http://127.0.0.1:9"], ["http.sslVerify", () => "false"],
    ["http.curloptResolve", () => "host.example:443:127.0.0.1"], ["url.https://b.example/.insteadOf", () => "https://host.example/"],
  ];

  it("is shown and committed in the panel, and pushed from a terminal", async () => {
    for (const [index, [key, value]] of CHANGES.entries()) {
      const dir = project(`changed-${index}`);
      git(dir, "remote", "add", "origin", "https://host.example/r.git");
      git(dir, "config", key, value());
      writeFileSync(join(dir, "a.txt"), "two\n");
      const service = panel();
      expect((await service.status(dir)).files).toHaveLength(1);
      expect(await service.commit({ cwd: dir, paths: ["a.txt"], message: "two" })).toMatchObject({ ok: true });
      expect(await service.push(dir)).toEqual({ ok: false,
        message: `This project's own git settings change how git reaches its remote (${key.toLowerCase()}). Push from a terminal instead.` });
      expect(ran(), key).toBe(false);
    }
  });

  it("gets all that works without the remote, and Git LFS starts nothing those settings name", async () => {
    standInLfs();
    for (const [index, [key, value]] of PROGRAMS.entries()) {
      const dir = lfsProject(`lfs-${index}`);
      git(dir, "config", key, value());
      const lfsRan = (): boolean => { const file = join(root, "lfs-ran"); const found = existsSync(file); rmSync(file, { force: true }); return found; };
      // Each one below has Git LFS read or write a file.
      touch(dir, "a.txt");
      expect((await api().gitPrs(dir)).local, key).toEqual({ branch: "main", dirty: 0 });
      expect([lfsRan(), ran()], `count, ${key}`).toEqual([true, false]);
      touch(dir, "a.txt");
      expect(await workflow().getProject(dir), key).toMatchObject({ dirtyFiles: 0 });
      expect([lfsRan(), ran()], `settings, ${key}`).toEqual([true, false]);
      touch(dir, "a.txt");
      expect(await checkpoints().record("chat", "turn", dir), key).toMatchObject({ ok: true });
      expect([lfsRan(), ran()], `checkpoint, ${key}`).toEqual([true, false]);
      expect(await workflow().prepareSession(dir, { hint: "chat" }), key).toMatchObject({ isolated: true });
      expect([lfsRan(), ran()], `chat's worktree, ${key}`).toEqual([true, false]);
      const worktrees = jobs();
      const tree = await worktrees.create(dir, `job_${index}`);
      expect([lfsRan(), ran()], `job's worktree, ${key}`).toEqual([true, false]);
      writeFileSync(join(tree.path, "job.txt"), "job\n");
      expect((await worktrees.changes(tree)).files, key).toHaveLength(1);
      expect([lfsRan(), ran()], `job's changes, ${key}`).toEqual([true, false]);
      await worktrees.bringIn(tree, dir);
      expect([lfsRan(), ran()], `bring in, ${key}`).toEqual([true, false]);
      expect((await panel().status(dir)).files.map(file => file.path), key).toEqual(["job.txt"]);
      expect(await panel().commit({ cwd: dir, paths: ["job.txt"], message: "job" }), key).toMatchObject({ ok: true });
      expect([lfsRan(), ran()], `commit, ${key}`).toEqual([true, false]);
      expect(await api().goalApply({ cwd: dir, runId: RUN_ID, commit: null }), key).toMatchObject({ ok: true, outcome: "merged" });
      expect([lfsRan(), ran()], `apply, ${key}`).toEqual([true, false]);
    }
  });

  it("does not take the person's own login helper from Git LFS in an ordinary project", async () => {
    standInLfs();
    git(root, "config", "--global", "credential.helper", `!touch "${marker}"; :`);
    const dir = lfsProject();
    rmSync(marker, { force: true });
    for (const make of [() => workflow().prepareSession(dir, { hint: "chat" }), () => jobs().create(dir, "job_one"), () => api().goalApply({ cwd: dir, runId: RUN_ID, commit: null })]) {
      await make();
      expect(ran()).toBe(true);
      rmSync(marker);
    }
  });

  it("gets no missing object of a partial clone over it, and gets it without", async () => {
    const source = project("source");
    git(source, "config", "uploadpack.allowFilter", "true");
    writeFileSync(join(source, "b.md"), "bee\n");
    git(source, "add", ".");
    git(source, "commit", "-q", "-m", "bee");
    const dir = join(root, "partial");
    git(root, "clone", "-q", "--no-local", "--filter=blob:none", "--no-checkout", `file://${source}`, dir);
    for (const [index, [key, value, url]] of ([
      ["http.proxy", "http://127.0.0.1:9"], ["remote.origin.uploadpack", `touch "${marker}"; git-upload-pack`],
      ["core.sshCommand", `touch "${marker}"; false`, "ssh://host.example/r"], ["protocol.ext.allow", "always", `ext::sh -c touch% ${marker}`],
    ] as const).entries()) {
      git(dir, "config", key, value);
      git(dir, "remote", "set-url", "origin", url ?? `file://${source}`);
      await expect(jobs().create(dir, `job_${index}`), key).rejects.toThrow("Could not make the job's worktree.");
      await expect(workflow().prepareSession(dir, { hint: "chat" }), key).rejects.toThrow("Could not create the isolated Git worktree.");
      expect(ran(), key).toBe(false);
      git(dir, "config", "--unset", key);
    }
    expect(git(dir, "worktree", "list").split("\n")).toHaveLength(1);
    git(dir, "remote", "set-url", "origin", `file://${source}`);
    expect(readFileSync(join((await jobs().create(dir, "job_last")).path, "b.md"), "utf8")).toBe("bee\n");
    expect(readFileSync(join((await workflow().prepareSession(dir, { hint: "chat" }))!.cwd, "b.md"), "utf8")).toBe("bee\n");
  });
});
