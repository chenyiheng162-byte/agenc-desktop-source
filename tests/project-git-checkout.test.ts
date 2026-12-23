import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCheckpointService } from "../src/main/checkpoints.js";
import { JobWorktrees } from "../src/main/delegation/jobWorktree.js";
import { createGitPanelService } from "../src/main/gitPanel.js";
import { createGitWorkflowService } from "../src/main/gitWorkflow.js";
import { applyGoalRun } from "../src/main/goalApply.js";
import { gitIn, type RunCommand } from "../src/main/goalGit.js";

// The app's git works in the project's own folder, whichever way that folder is a checkout, and in no other.
const RUN_ID = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const ELSEWHERE = "This project's own git settings place its files in another folder";
let root: string;
/** A folder with files of its own, above the project. */
let above: string;
let dir: string;
let env: NodeJS.ProcessEnv;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = promisify(execFile) as unknown as RunCommand;

const panel = () => createGitPanelService({ worktreesDirectory: join(root, "worktrees"), storageDirectory: join(root, "panel"), env });
const workflow = () => createGitWorkflowService(join(root, "workflow"), { env });
const checkpoints = () => createCheckpointService({ storageDirectory: join(root, "checkpoints"), env });
const jobs = () => new JobWorktrees({ storageDirectory: join(above, "jobs"), env });
const apply = (cwd: string) => applyGoalRun({ runId: RUN_ID, commit: null, cwd }, gitIn(cwd, run, env));

function commit(cwd: string, file: string, message: string): void {
  mkdirSync(join(cwd, file, ".."), { recursive: true });
  writeFileSync(join(cwd, file), `${message}\n`);
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", message);
}

/** A Goal's change that adds sub/new.txt, kept only under its run's ref. */
function goalChange(cwd: string): void {
  const branch = git(cwd, "branch", "--show-current");
  git(cwd, "checkout", "-q", "--detach");
  commit(cwd, "sub/new.txt", "goal");
  git(cwd, "update-ref", `refs/agenc/runs/${RUN_ID}`, "HEAD");
  git(cwd, "checkout", "-q", branch);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "project-git-checkout-")));
  above = join(root, "above");
  dir = join(above, "work", "project");
  mkdirSync(join(above, "own"), { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(above, "own", "note.txt"), "not the project's\n");
  env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1" });
  mkdirSync(env.HOME!);
  writeFileSync(join(env.HOME!, ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n[protocol \"file\"]\n\tallow = always\n");
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "a.txt", "one");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("a project whose settings place its files in another folder", () => {
  it("gets no Goal change: nothing is written in that folder", async () => {
    goalChange(dir);
    git(dir, "update-index", "--skip-worktree", "a.txt");
    git(dir, "config", "core.worktree", above);
    const head = git(dir, "rev-parse", "HEAD");
    const result = await apply(dir);
    expect(result).toMatchObject({ ok: false, reason: "failed", message: `${ELSEWHERE}, so AgenC did not apply the change.` });
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(above, "sub"))).toBe(false);
  });

  it("gets no job's changes, and no job", async () => {
    const worktrees = jobs();
    const tree = await worktrees.create(dir, "job_one");
    mkdirSync(join(tree.path, "sub"));
    writeFileSync(join(tree.path, "sub", "new.txt"), "job\n");
    git(dir, "config", "core.worktree", above);
    await expect(worktrees.bringIn(tree, dir)).rejects.toThrow(`${ELSEWHERE}, so AgenC did not bring the changes in.`);
    expect(existsSync(join(above, "sub"))).toBe(false);
    await expect(worktrees.create(dir, "job_two")).rejects.toThrow(`${ELSEWHERE}, so AgenC did not make a worktree.`);
    git(dir, "config", "--unset", "core.worktree");
    await worktrees.bringIn(tree, dir);
    expect(readFileSync(join(dir, "sub", "new.txt"), "utf8")).toBe("job\n");
  });

  it("is refused by the panel, the git settings and the checkpoints", async () => {
    // The other folder is a repository too, so that git would go on there.
    git(above, "init", "-q", "-b", "other");
    commit(above, "own/note.txt", "other");
    writeFileSync(join(above, "own", "note.txt"), "changed\n");
    git(dir, "config", "core.worktree", above);
    await expect(panel().status(dir)).rejects.toThrow(ELSEWHERE);
    await expect(workflow().getProject(dir)).rejects.toThrow(ELSEWHERE);
    const checkpoint = await checkpoints().record("chat", "turn", dir);
    expect(checkpoint.ok || checkpoint.message).toContain(ELSEWHERE);
    expect(git(above, "for-each-ref", "refs/agenc")).toBe("");
  });
});

/**
 * Every way the .git of a project leads to the repository of another one, which keeps its files in `other`. For the one
 * marked, git finds no project in this folder, so its checkpoint is taken in AgenC's own store, as for a plain folder.
 */
const ANOTHERS: readonly [name: string, plant: (other: string) => void, plain?: true][] = [
  ["a .git file", other => { rmSync(join(dir, ".git"), { recursive: true }); writeFileSync(join(dir, ".git"), `gitdir: ${join(other, ".git")}\n`); }],
  ["a .git that is a link", other => { rmSync(join(dir, ".git"), { recursive: true }); symlinkSync(join(other, ".git"), join(dir, ".git")); }],
  ["a commondir file", other => { writeFileSync(join(dir, ".git", "commondir"), `${join(other, ".git")}\n`); }],
  ["a commondir file, with a record that names this folder", other => {
    writeFileSync(join(dir, ".git", "commondir"), `${join(other, ".git")}\n`);
    writeFileSync(join(dir, ".git", "gitdir"), `${join(dir, ".git")}\n`);
  }],
  ["a link for its objects", other => { rmSync(join(dir, ".git", "objects"), { recursive: true }); symlinkSync(join(other, ".git", "objects"), join(dir, ".git", "objects")); }],
  ["links for its branches and objects", other => {
    for (const name of ["refs", "objects"]) { rmSync(join(dir, ".git", name), { recursive: true }); symlinkSync(join(other, ".git", name), join(dir, ".git", name)); }
  }],
  ["a link above its own branch", other => {
    git(dir, "branch", "-m", "work/one");
    git(other, "branch", "work/one");
    rmSync(join(dir, ".git", "refs", "heads", "work"), { recursive: true });
    symlinkSync(join(other, ".git", "refs", "heads", "work"), join(dir, ".git", "refs", "heads", "work"));
  }],
  ["a .git file, to one that names its own folder", other => {
    git(other, "config", "core.worktree", other);
    rmSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, ".git"), `gitdir: ${join(other, ".git")}\n`);
  }, true],
  ["a .git file that names a worktree of it", other => {
    git(other, "worktree", "add", "-q", "-b", "side", join(root, "side"));
    rmSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, ".git"), `gitdir: ${join(other, ".git", "worktrees", "side")}\n`);
  }],
];

describe("a project whose .git leads to another project's repository", () => {
  const ANOTHERS_REPOSITORY = "This project's .git leads to another project's repository";
  for (const [name, plant, plain] of ANOTHERS) {
    it(`changes nothing there: ${name}`, async () => {
      const other = join(root, "other");
      mkdirSync(other);
      git(other, "init", "-q", "-b", "main");
      commit(other, "o.txt", "other");
      const worktrees = jobs();
      const tree = await worktrees.create(dir, "job_one");
      writeFileSync(join(tree.path, "new.txt"), "job\n");
      goalChange(dir);
      git(other, "fetch", "-q", dir, `refs/agenc/runs/${RUN_ID}:refs/agenc/runs/${RUN_ID}`);
      plant(other);
      const before = git(other, "for-each-ref");
      writeFileSync(join(dir, "a.txt"), "changed\n");

      expect(await panel().commit({ cwd: dir, paths: ["a.txt"], message: "changed" })).toMatchObject({ ok: false, message: `${ANOTHERS_REPOSITORY}. Use a terminal for this project.` });
      expect(await apply(dir)).toMatchObject({ ok: false, message: `${ANOTHERS_REPOSITORY}, so AgenC did not apply the change.` });
      await expect(worktrees.create(dir, "job_two")).rejects.toThrow(`${ANOTHERS_REPOSITORY}, so AgenC did not make a worktree.`);
      await expect(workflow().getProject(dir)).rejects.toThrow(ANOTHERS_REPOSITORY);
      await expect(workflow().prepareSession(dir, { hint: "chat" })).rejects.toThrow(`${ANOTHERS_REPOSITORY}, so AgenC did not make a worktree. Start the chat without one.`);
      const checkpoint = await checkpoints().record("chat", "turn", dir);
      expect(checkpoint.ok || checkpoint.message).toBe(plain ?? `${ANOTHERS_REPOSITORY}. No checkpoint is taken.`);
      expect(git(other, "for-each-ref")).toBe(before);
      expect(git(other, "status", "--porcelain")).toBe("");
    });
  }
});

describe("a chat in such a project", () => {
  it("says why it gets no worktree, asked for or by the saved setting, and starts without one otherwise", async () => {
    const service = workflow();
    const { revision, preferences } = await service.getProject(dir);
    git(dir, "config", "core.worktree", above);
    await expect(service.prepareSession(dir, { hint: "chat" })).rejects.toThrow(`${ELSEWHERE}, so AgenC did not make a worktree. Start the chat without one.`);
    expect(await service.prepareSession(dir)).toBeNull();
    git(dir, "config", "--unset", "core.worktree");
    await service.savePreferences({ cwd: dir, expectedRevision: revision, preferences: { ...preferences, workspaceMode: "worktree" } });
    git(dir, "config", "core.worktree", above);
    await expect(service.prepareSession(dir)).rejects.toThrow(`${ELSEWHERE}, so AgenC did not set up the chat as saved in Settings, Git.`);
    const plain = join(root, "plain");
    mkdirSync(plain);
    await expect(service.prepareSession(plain, { hint: "chat" })).rejects.toThrow("This folder is not a git project");
  });
});

describe("a job's worktree whose .git file names another repository", () => {
  it("is not read, and stays", async () => {
    const worktrees = jobs();
    const tree = await worktrees.create(dir, "job_one");
    const other = join(tree.path, "other.git");
    git(dir, "clone", "-q", "--bare", dir, other);
    git(other, "config", "core.bare", "false");
    git(other, "config", "core.worktree", above);
    writeFileSync(join(tree.path, ".git"), `gitdir: ${other}\n`);
    const changes = await worktrees.changes(tree);
    expect(changes).toMatchObject({ files: [], diff: "", refused: expect.stringContaining("no longer the worktree made for it") });
    await expect(worktrees.bringIn(tree, dir)).rejects.toThrow("no longer the worktree made for it");
    // The same for one whose files are where they belong: it is not the project's repository.
    git(other, "config", "--unset", "core.worktree");
    expect((await worktrees.changes(tree)).refused).toContain("no longer the worktree made for it");
  });
});

/** Every way a project's folder is a checkout of its repository. */
const CHECKOUTS: readonly [name: string, make: () => string][] = [
  ["a repository of its own", () => dir],
  ["a folder inside it", () => { mkdirSync(join(dir, "packages", "web"), { recursive: true }); return join(dir, "packages", "web"); }],
  ["a linked worktree", () => { const tree = join(root, "linked"); git(dir, "worktree", "add", "-q", "-b", "linked", tree); return tree; }],
  ["a linked worktree of a bare repository", () => {
    const bare = join(root, "bare.git");
    git(dir, "clone", "-q", "--bare", dir, bare);
    const tree = join(root, "from-bare");
    git(bare, "worktree", "add", "-q", tree, "main");
    return tree;
  }],
  ["a submodule", () => {
    const parent = join(root, "parent");
    mkdirSync(parent);
    git(parent, "init", "-q", "-b", "main");
    commit(parent, "p.txt", "parent");
    git(parent, "submodule", "add", "-q", dir, "module");
    return join(parent, "module");
  }],
  ["a repository kept in another folder", () => { const away = join(root, "away.git"); git(dir, "init", "-q", `--separate-git-dir=${away}`); return dir; }],
  ["a repository kept as .git in a folder of its own", () => { const away = join(root, "away"); mkdirSync(away); git(dir, "init", "-q", `--separate-git-dir=${join(away, ".git")}`); return dir; }],
  ["a .git that is a link", () => { const away = join(root, "away"); renameSync(join(dir, ".git"), away); symlinkSync(away, join(dir, ".git")); return dir; }],
  ["links in .git to a store of repositories", () => {
    const store = join(root, "store", "project.git");
    mkdirSync(store, { recursive: true });
    for (const name of ["refs", "objects"]) { renameSync(join(dir, ".git", name), join(store, name)); symlinkSync(join(store, name), join(dir, ".git", name)); }
    return dir;
  }],
  ["a linked worktree that was moved", () => {
    git(dir, "worktree", "add", "-q", "-b", "linked", join(root, "linked"));
    renameSync(join(root, "linked"), join(root, "moved"));
    return join(root, "moved");
  }],
  ["a link to the project", () => { const link = join(root, "link"); symlinkSync(dir, link); return link; }],
  ["core.worktree that names the project itself", () => { git(dir, "config", "core.worktree", dir); return dir; }],
];

describe("the project's own folder", () => {
  for (const [name, make] of CHECKOUTS) {
    it(`works with ${name}`, async () => {
      const cwd = make();
      const top = realpathSync(git(cwd, "rev-parse", "--show-toplevel"));
      goalChange(top);
      writeFileSync(join(top, "untracked.txt"), "new\n");

      expect((await panel().status(cwd)).files.map(file => file.path)).toEqual(["untracked.txt"]);
      expect(await workflow().getProject(cwd)).toMatchObject({ root: top, dirtyFiles: 1 });
      expect(await checkpoints().record("chat", "turn", cwd)).toMatchObject({ ok: true });
      expect(git(cwd, "show", "refs/agenc/checkpoints/chat/turn:untracked.txt")).toBe("new");

      const worktrees = jobs();
      const tree = await worktrees.create(cwd, "job_one");
      writeFileSync(join(tree.path, "job.txt"), "job\n");
      expect((await worktrees.changes(tree)).files).toEqual([{ path: "job.txt", added: 1, removed: 0, op: "add" }]);
      await worktrees.bringIn(tree, cwd);
      expect(readFileSync(join(top, "job.txt"), "utf8")).toBe("job\n");
      await worktrees.remove(tree);
      expect(existsSync(tree.path)).toBe(false);

      expect(await apply(cwd)).toMatchObject({ ok: true, outcome: "fast-forward" });
      expect(readFileSync(join(top, "sub", "new.txt"), "utf8")).toBe("goal\n");
    });
  }
});
