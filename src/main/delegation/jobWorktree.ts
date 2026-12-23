/**
 * Each delegated job works in a git worktree of its own, on a branch of its
 * own, made from the parent chat's project at its current commit. When the
 * job ends, its changes are read back as a diff; they reach the person's
 * project only when the person presses "Bring in", which applies the diff to
 * the project's working tree, uncommitted. Nothing is merged or committed by
 * itself.
 *
 * Git runs with argument arrays, no hooks, no fsmonitor and no submodule
 * walks, and none of the caller's GIT_* variables. A project whose own config
 * names a program is refused, as in the git panel (gitConfigGuard.ts), and so
 * is a job's worktree whose settings came to name one while the job ran: its
 * changes are then not read, and they stay in its folder. Both folders are
 * named to git, never looked up again: a `.git` file or `core.worktree` can
 * place a project's files elsewhere.
 */

import { execFile } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  addWorktree, checkoutRefusal, gitCommand, guardedGitEnvironment, guardedGitOptions, projectGitSettings, type ProjectGitSettings,
} from "../gitConfigGuard.js";
import type { DelegationChangedFile } from "../../shared/delegation.js";

export const MAX_DIFF_CHARS = 256 * 1024;

/** Where job worktrees live: a sibling of Desktop's own folder ("AgenC" -> "AgenC-jobs"). */
export function jobsFolder(userDataPath: string): string {
  return join(dirname(userDataPath), `${basename(userDataPath)}-jobs`);
}

/** The one folder in it that holds the worktrees, one per job; the rest of it is Desktop's own. */
export function jobWorktreesFolder(jobs: string): string {
  return join(jobs, "worktrees");
}

export interface JobWorktree {
  readonly path: string;
  readonly branch: string;
  /** The commit it started from. */
  readonly base: string;
  /** The project it came from. */
  readonly sourceRoot: string;
}

export interface JobChanges {
  readonly files: readonly DelegationChangedFile[];
  readonly diff: string;
  readonly cut: boolean;
  /** Why the changes were not read, in words for the person. */
  readonly refused?: string;
}

export class WorktreeError extends Error {}

const namesProgram = (key: string): string => `This project's own git settings name a program for git to run (${key})`;

export interface JobWorktreesOptions {
  /** Where worktrees and the disabled hooks folder live. */
  readonly storageDirectory: string;
  readonly env?: NodeJS.ProcessEnv;
}

export class JobWorktrees {
  readonly #storage: string;
  /** Without a transport, for all but a checkout that may have to fetch what a partial clone left out. */
  readonly #env: NodeJS.ProcessEnv;
  readonly #onlineEnv: NodeJS.ProcessEnv;

  constructor(options: JobWorktreesOptions) {
    this.#storage = options.storageDirectory;
    const env = (offline: boolean) => ({ ...guardedGitEnvironment(options.env ?? process.env, offline), GIT_OPTIONAL_LOCKS: "0" });
    this.#env = env(true);
    this.#onlineEnv = env(false);
  }

  #git(cwd: string, args: readonly string[], input?: string, env: NodeJS.ProcessEnv = this.#env): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile("git", ["--no-pager", ...guardedGitOptions(join(this.#storage, "disabled-hooks")), ...args], {
        cwd, env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", windowsHide: true,
      }, (error, stdout) => {
        // Git's own words can hold private config: they stay out of the message.
        if (error) reject(new WorktreeError(`git ${gitCommand(args)} failed`));
        else resolve(stdout);
      });
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  /** The checkout a folder is in: its top, git's arguments that name both the top and the repository, and why git must not work there, or null. */
  async #checkout(cwd: string): Promise<{ top: string; gitDir: string; args: string[]; elsewhere: string | null }> {
    const [top = "", gitDir = ""] = (await this.#git(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])).split(/\r?\n/);
    const root = realpathSync(top);
    return { top: root, gitDir: realpathSync(gitDir), args: [`--git-dir=${gitDir}`, `--work-tree=${root}`], elsewhere: await checkoutRefusal(cwd, root, gitDir) };
  }

  /** git's arguments for a job's own checkout, or null when its folder is no longer the one made for it. */
  async #jobCheckout(worktree: JobWorktree): Promise<string[] | null> {
    try {
      const { top, gitDir, args, elsewhere } = await this.#checkout(worktree.path);
      const common = resolve(worktree.sourceRoot, (await this.#git(worktree.sourceRoot, ["rev-parse", "--git-common-dir"])).trim());
      return elsewhere === null && top === realpathSync(worktree.path) && dirname(gitDir) === join(realpathSync(common), "worktrees") ? args : null;
    } catch { return null; }
  }

  /** What this folder's settings do to git (gitConfigGuard.ts), and why git must not read or write files under them, or null. */
  async #settings(cwd: string, place: readonly string[] = []): Promise<ProjectGitSettings & { refusal: string | null }> {
    let listing: string;
    try { listing = await this.#git(cwd, [...place, "config", "--list", "--show-scope", "-z"]); }
    catch { return { program: null, remote: null, without: [], refusal: "This project's own git settings could not be read" }; }
    const own = projectGitSettings(listing);
    return { ...own, refusal: own.program === null ? null : namesProgram(own.program) };
  }

  /** A new worktree for a job, from the project's current commit. */
  async create(sourceCwd: string, jobId: string): Promise<JobWorktree> {
    let source: { top: string; elsewhere: string | null };
    try { source = await this.#checkout(sourceCwd); }
    catch { throw new WorktreeError("This chat's folder is not a git project, so the job cannot get a worktree of its own."); }
    if (source.elsewhere !== null) throw new WorktreeError(`${source.elsewhere}, so AgenC did not make a worktree.`);
    const root = source.top;
    const settings = await this.#settings(root);
    if (settings.refusal !== null) throw new WorktreeError(`${settings.refusal}, so AgenC did not make a worktree.`);
    let base: string;
    try { base = (await this.#git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim(); }
    catch { throw new WorktreeError("This project has no commit yet, so a job cannot get a worktree. Make a first commit first."); }
    mkdirSync(jobWorktreesFolder(this.#storage), { recursive: true, mode: 0o700 });
    mkdirSync(join(this.#storage, "disabled-hooks"), { recursive: true, mode: 0o700 });
    const slug = jobId.replace(/^job_/, "").replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase();
    const branch = `agenc/job-${slug}`;
    const path = join(jobWorktreesFolder(this.#storage), `job-${slug}`);
    let program: string | null;
    try {
      program = await addWorktree((cwd, args, offline) => this.#git(cwd, args, undefined, offline ? this.#env : this.#onlineEnv), root, settings, { folder: path, branch, base });
    } catch { throw new WorktreeError("Could not make the job's worktree."); }
    if (program !== null) throw new WorktreeError(`${namesProgram(program)}, so AgenC did not make a worktree.`);
    return { path: realpathSync(path), branch, base, sourceRoot: root };
  }

  /** What the job changed since it started: committed, staged, unstaged and new files. */
  async changes(worktree: JobWorktree): Promise<JobChanges> {
    // The job could write its worktree's and the project's git settings while it ran.
    const place = await this.#jobCheckout(worktree);
    const { refusal, without } = place === null ? { refusal: "The job's folder is no longer the worktree made for it", without: [] }
      : await this.#settings(worktree.path, place);
    if (place === null || refusal !== null) {
      return { files: [], diff: "", cut: false, refused: `${refusal}, so AgenC did not read the job's changes. They are still in the job's folder.` };
    }
    const git = (...args: string[]): Promise<string> => this.#git(worktree.path, [...place, ...without, ...args]).catch(() => "");
    // New files count too: mark them as intended, in the worktree's own index only.
    // Submodules are left out: git add runs git inside each of them, under its own settings.
    const staged = await git("ls-files", "-s", "-z");
    const submodules = staged.split("\0").filter((entry) => entry.startsWith("160000 "))
      .map((entry) => `:(top,exclude,literal)${entry.slice(entry.indexOf("\t") + 1)}`);
    await git("add", "--intent-to-add", "--all", "--", ":/", ...submodules);
    const diffFlags = ["--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--no-renames"];
    const numstat = await git("diff", "--numstat", "-z", ...diffFlags, worktree.base);
    const status = await git("diff", "--name-status", "-z", ...diffFlags, worktree.base);
    const ops = new Map<string, DelegationChangedFile["op"]>();
    const statusParts = status.split("\0");
    for (let i = 0; i + 1 < statusParts.length; i += 2) {
      const code = statusParts[i]!;
      ops.set(statusParts[i + 1]!, code.startsWith("A") ? "add" : code.startsWith("D") ? "delete" : "update");
    }
    const files: DelegationChangedFile[] = [];
    for (const record of numstat.split("\0")) {
      const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record);
      if (match === null) continue;
      const path = match[3]!;
      files.push({ path, added: match[1] === "-" ? 0 : Number(match[1]), removed: match[2] === "-" ? 0 : Number(match[2]), op: ops.get(path) ?? "update" });
    }
    let diff = await git("diff", "--no-color", "--binary", ...diffFlags, worktree.base);
    const cut = diff.length > MAX_DIFF_CHARS;
    if (cut) diff = diff.slice(0, MAX_DIFF_CHARS);
    return { files, diff, cut };
  }

  /**
   * Bring the job's changes into the project's working tree, uncommitted. The
   * whole diff applies or nothing does.
   */
  async bringIn(worktree: JobWorktree, targetCwd: string): Promise<void> {
    const { diff, cut, refused } = await this.changes(worktree);
    if (refused !== undefined) throw new WorktreeError(refused);
    if (cut) throw new WorktreeError("These changes are too big to bring in from here. Open the job's folder to look at them.");
    if (diff.trim().length === 0) throw new WorktreeError("The job changed no files.");
    let target: { top: string; args: string[]; elsewhere: string | null };
    try { target = await this.#checkout(targetCwd); }
    catch { throw new WorktreeError("The chat's folder is no longer a git project."); }
    const { refusal, without } = target.elsewhere === null ? await this.#settings(target.top, target.args) : { refusal: target.elsewhere, without: [] };
    if (refusal !== null) throw new WorktreeError(`${refusal}, so AgenC did not bring the changes in.`);
    const place = [...target.args, ...without];
    try { await this.#git(target.top, [...place, "apply", "--check", "--whitespace=nowarn", "-"], diff); }
    catch { throw new WorktreeError("These changes do not apply cleanly to your project any more. Open the job's folder to look at them."); }
    await this.#git(target.top, [...place, "apply", "--whitespace=nowarn", "-"], diff);
  }

  /**
   * Remove a job's worktree (the person discarded the changes). Its branch goes
   * too only when nothing on it is unmerged (-d); otherwise it stays.
   */
  async remove(worktree: JobWorktree): Promise<void> {
    // Neither reads a file's contents.
    await this.#git(worktree.sourceRoot, ["worktree", "remove", "--force", "--", worktree.path]).catch(() => "");
    await this.#git(worktree.sourceRoot, ["branch", "-d", "--", worktree.branch]).catch(() => "");
  }
}
