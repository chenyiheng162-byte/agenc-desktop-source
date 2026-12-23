/**
 * A chat's agent can write the project's own git config (.git/config and a
 * worktree's config.worktree), and a folder the person opens can come with one.
 * Settings there that make git start a program, or send a push somewhere that
 * runs code, must never take effect because the app ran git. Every git the app
 * runs in a project takes its options (`guardedGitOptions`) and its environment
 * (`guardedGitEnvironment`) from here. A git that reads or writes file contents
 * runs only after `projectGitSettings` found no program in what git lists for
 * that same folder, and `checkoutRefusal` said that the project's files and its
 * repository are its own. A new worktree is made by `addWorktree`.
 */
import { promises as fs } from "node:fs";
import path from "node:path";

/** Keys whose value git, or Git LFS, starts as a program while it reads and writes files. */
const PROGRAM_KEY = new RegExp("^(" + [
  "gpg\\..*(program|command)",
  "filter\\..+\\.(clean|smudge|process)",
  "diff\\.external", "diff\\..+\\.(textconv|command)",
  "merge\\..+\\.driver",
  "gc\\.recentobjectshook",
  // Hooks named in the config instead of the hooks folder, which core.hooksPath does not switch off.
  "hook\\..+\\.command",
  // What Git LFS starts itself, below its own standard filter.
  "lfs\\.(.+\\.)?(standalonetransferagent|customtransfer\\..+\\.(path|args)|extension\\..+\\.(clean|smudge))",
].join("|") + ")$");

/** Keys that decide how git reaches a remote, what it trusts there and what it starts for it. */
const REMOTE_KEY = new RegExp("^(" + [
  "core\\.(sshcommand|askpass|gitproxy|alternaterefscommand)", "ssh\\.variant",
  "credential\\..*(helper|protectprotocol)",
  "http\\.(.+\\.)?(proxy|sslverify|sslcainfo|sslcapath|curloptresolve|savecookies|delegation)",
  "remote\\..+\\.(proxy|receivepack|uploadpack|vcs)",
  "protocol\\.(.+\\.)?allow",
  "url\\..+\\.(insteadof|pushinsteadof)",
].join("|") + ")$");

/** A value that starts nothing the project brought: empty switches a setting off, and true and false are the system's own. */
const STARTS_NOTHING = /^(|true|false)$/;
/** How git reads a yes and a no. An empty value is a no, and a key alone, with no value, a yes. */
const YES = /^(true|yes|on|[1-9]\d*)$/i;
const NO = /^(|false|no|off|0)$/i;

/** Whether `protocol.<name>.allow` or `protocol.allow` lets git use a transport it would not use by itself. */
function widensProtocol(key: string, value: string): boolean {
  const name = /^protocol\.(?:(.+)\.)?allow$/.exec(key)?.[1];
  const policy = value.toLowerCase();
  if (policy === "never") return false;
  // Git's own policy: always for these, never for ext, which runs a command, and user for every other. Without a name it is one for all.
  if (name === undefined || name === "ext") return true;
  return !(policy === "user" || (policy === "always" && ["http", "https", "git", "ssh"].includes(name)));
}

/** Whether a setting about remotes says what git would do without it. `given` is null for a key alone. */
function isPlainRemote(key: string, given: string | null): boolean {
  const value = given ?? "";
  if (key.startsWith("protocol.")) return !widensProtocol(key, value);
  if (key.startsWith("url.")) return false;
  if (key === "ssh.variant") return /^(|auto|ssh)$/i.test(value);
  if (key === "core.sshcommand" && value === "ssh") return true;
  if (key === "core.gitproxy" && /^none( for |$)/.test(value)) return true;
  if (/\.(uploadpack|receivepack)$/.test(key) && /^git-(upload|receive)-pack$/.test(value)) return true;
  if (/\.(sslverify|protectprotocol)$/.test(key)) return given === null || YES.test(value);
  if (key.endsWith(".delegation")) return /^(|none)$/i.test(value);
  if (key.endsWith(".savecookies")) return given !== null && NO.test(value);
  if (/^http\.|\.proxy$/.test(key)) return value === "";
  return STARTS_NOTHING.test(value);
}

/**
 * git's options that put a setting about remotes back, by the key as the project wrote it, or null where they cannot.
 * A git with no transport does not use these settings, but Git LFS, which it starts for a file, reads them as well and
 * fetches by itself.
 */
function putBack(key: string): string[] | null {
  const lower = key.toLowerCase();
  if (/^credential\..*helper$/.test(lower)) return ["-c", "credential.helper="];
  if (lower === "core.sshcommand") return ["-c", "core.sshCommand=ssh"];
  if (lower === "core.askpass") return ["-c", "core.askPass="];
  if (!/^(http\..*(proxy|sslverify|sslcainfo|sslcapath)|credential\..*protectprotocol)$/.test(lower)) return [];
  // An address with "=" in it cannot be named in an option.
  return key.includes("=") ? null : ["-c", `${key}=${/\.(sslverify|protectprotocol)$/.test(lower) ? "true" : ""}`];
}

/** What the settings a project itself makes do to a git the app runs there. */
export interface ProjectGitSettings {
  /** The first one that names a program for git to run on the project's files: no such git runs then. */
  readonly program: string | null;
  /**
   * The first one that changes how git reaches a remote, what it trusts there or what it starts for it. A push is
   * refused then. Any other git gets no transport (`offline`) and the options in `without`.
   */
  readonly remote: string | null;
  readonly without: readonly string[];
}

/**
 * Reads `git config --list --show-scope -z`, which holds what included files set too. Git LFS's standard filter and the
 * built-in fsmonitor (true or false) are fine, and so is a value that switches a setting off.
 */
export function projectGitSettings(listing: string): ProjectGitSettings {
  let program: string | null = null;
  let remote: string | null = null;
  const without: string[] = [];
  const entries = listing.split("\0");
  for (let i = 0; i + 1 < entries.length; i += 2) {
    if (entries[i] !== "local" && entries[i] !== "worktree") continue;
    const newline = entries[i + 1].indexOf("\n");
    const written = newline < 0 ? entries[i + 1] : entries[i + 1].slice(0, newline);
    const key = written.toLowerCase();
    const given = newline < 0 ? null : entries[i + 1].slice(newline + 1).trim();
    // Where git wants a program, a key alone is an error, and nothing starts.
    const value = given ?? "";
    if (REMOTE_KEY.test(key)) {
      if (isPlainRemote(key, given)) continue;
      remote ??= key;
      const options = putBack(written);
      if (options === null) program ??= key;
      else without.push(...options);
    } else if (key === "core.fsmonitor") {
      if (!YES.test(value) && !NO.test(value)) program ??= key;
    } else if (PROGRAM_KEY.test(key) && !STARTS_NOTHING.test(value)) {
      if (/^filter\.lfs\.(clean|smudge|process)$/.test(key) && /^git-lfs (clean|smudge|filter-process)( --skip)?( -- %f)?$/.test(value)) continue;
      program ??= key;
    }
  }
  return { program, remote, without };
}

export const projectProgramSetting = (listing: string): string | null => projectGitSettings(listing).program;

/**
 * Whether `top`, the folder git names as the top of a project, is a checkout of the repository in `gitDir`: its own
 * `.git` is that repository, or a file that names it, as in a linked worktree or a submodule. `core.worktree` places a
 * project's files in any other folder, and git would then read and write there.
 */
async function isCheckoutOf(top: string, gitDir: string): Promise<boolean> {
  try {
    let place = path.join(top, ".git");
    if ((await fs.stat(place)).isFile()) {
      const named = /^gitdir: ([^\r\n]+)/.exec(await fs.readFile(place, "utf8"))?.[1];
      if (named === undefined) return false;
      place = path.resolve(top, named);
    }
    const [own, used] = await Promise.all([fs.stat(place, { bigint: true }), fs.stat(gitDir, { bigint: true })]);
    return own.dev === used.dev && own.ino === used.ino;
  } catch { return false; }
}

const inside = (file: string, folder: string): boolean => file === folder || file.startsWith(folder + path.sep);

/**
 * Whether what a commit here writes belongs to another folder's repository. A `.git` file, a commondir file or a link in
 * .git can lead there. Git itself makes three layouts only: a repository of the folder's own, wherever it is kept, a
 * linked worktree, and a submodule.
 */
async function isAnothers(top: string, gitDir: string): Promise<boolean> {
  const own = await fs.realpath(gitDir);
  const shared = await fs.readFile(path.join(own, "commondir"), "utf8").catch(() => null);
  const common = shared === null ? own : await fs.realpath(path.resolve(own, shared.trim()));
  if (shared === null) {
    // The .git of a folder that holds more than a repository kept there.
    if (path.basename(own) === ".git" && path.dirname(own) !== top && (await fs.readdir(path.dirname(own))).length > 1) return true;
  } else {
    // The repository's record of a linked worktree names it, or a place that is gone because the worktree was moved.
    const record = path.resolve(own, (await fs.readFile(path.join(own, "gitdir"), "utf8")).trim());
    const named = await fs.realpath(record).catch(() => null);
    if (path.dirname(own) !== path.join(common, "worktrees") || (named !== null && named !== path.join(top, ".git"))) return true;
  }
  const branch = /^ref: (refs\/heads\/.+)/.exec(await fs.readFile(path.join(own, "HEAD"), "utf8"))?.[1].split("/") ?? [];
  const written = [path.join(own, "HEAD"), path.join(own, "index"),
    ...["objects", "objects/pack", "packed-refs", "reftable", "refs"].map((name) => path.join(common, name)),
    ...branch.slice(1, -1).map((_, at) => path.join(common, ...branch.slice(0, at + 2)))];
  for (const file of written) {
    const real = await fs.realpath(file).catch(() => null);
    if (real !== null && !inside(real, own) && !inside(real, common) && real.split(path.sep).includes(".git")) return true;
  }
  return false;
}

/**
 * Why git must not work for a chat in `cwd` in `top`, the folder it names as the top of the project, with the repository
 * in `gitDir`: the start of a sentence. Null when both are the project's own.
 */
export async function checkoutRefusal(cwd: string, top: string, gitDir: string): Promise<string | null> {
  if (!await isCheckoutOf(top, gitDir)) return "This project's own git settings place its files in another folder";
  try {
    const [at, folder] = await Promise.all([fs.realpath(cwd), fs.realpath(top)]);
    if (inside(at, folder) && !await isAnothers(folder, gitDir)) return null;
  } catch { /* not a layout git makes */ }
  return "This project's .git leads to another project's repository";
}

/**
 * Adds a worktree on a new branch, for a project whose settings name no program (`own`), in the two steps git itself
 * takes. An include can hold in the new checkout only: a conditional one, or one named in config.worktree, which the
 * new checkout gets a copy of. So its files are written once git has listed the settings that hold there. Where those
 * name a program, no worktree and no branch stay, and the result is that setting.
 */
export async function addWorktree(
  git: (cwd: string, args: readonly string[], offline: boolean) => Promise<string>,
  root: string,
  own: ProjectGitSettings,
  { folder, branch, base }: { readonly folder: string; readonly branch: string; readonly base: string },
): Promise<string | null> {
  await git(root, [...own.without, "worktree", "add", "--no-checkout", "-b", branch, "--", folder, base], own.remote !== null);
  const remove = () => git(root, ["worktree", "remove", "--force", "--", folder], true).catch(() => "");
  let there: ProjectGitSettings;
  try {
    // Both folders are named to git: the settings can place the new checkout's files elsewhere.
    const place = [`--git-dir=${(await git(folder, ["rev-parse", "--absolute-git-dir"], true)).trim()}`, `--work-tree=${folder}`];
    there = projectGitSettings(await git(folder, [...place, "config", "--list", "--show-scope", "-z"], true));
    if (there.program === null) {
      await git(folder, [...place, ...there.without, "reset", "--hard"], there.remote !== null);
      return null;
    }
  } catch (error) { await remove(); throw error; }
  await remove();
  await git(root, ["branch", "-D", "--", branch], true).catch(() => "");
  return there.program;
}

/** Push only to a network remote: https, ssh, git, or user@host:path. Never a local folder or ext::. */
export function isNetworkRemote(url: string): boolean {
  const value = url.trim();
  if (/^(https|ssh|git):\/\/[^/\s]/i.test(value)) return true;
  // scp-like user@host:path; a drive letter or a path never has "@host:".
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)\S+$/.test(value);
}

/**
 * -c options for every git the app runs in a project: no fsmonitor, no submodule walk, no clean-up that writes packs
 * outside the repository, and no hooks unless `disabledHooks` is null. A project's .gitmodules wins over
 * diff.ignoreSubmodules, and `git add` looks into a submodule whatever it says: a status or diff also names
 * --ignore-submodules, and an add leaves submodules out.
 */
export function guardedGitOptions(disabledHooks: string | null): string[] {
  return ["-c", "core.fsmonitor=false", ...(disabledHooks === null ? [] : ["-c", `core.hooksPath=${disabledHooks}`]), "-c", "submodule.recurse=false",
    "-c", "diff.ignoreSubmodules=all", "-c", "status.submoduleSummary=false", "-c", "gc.repackFilterTo="];
}

/** The command in git's arguments, for a message. The options before it are ours, and name the person's folders. */
export const gitCommand = (args: readonly string[]): string => args.find((word, at) => !word.startsWith("-") && args[at - 1] !== "-c") ?? "";

/** Variables that name the person's own settings files, and the programs they reach a remote with. */
const SETTINGS_FILES = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"]);
const REMOTE_PROGRAMS = new Set(["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS"]);

/**
 * The environment of a git the app runs in a project. Of the caller's GIT_* variables only the person's own settings
 * files and remote programs stay: the others could point it at another repository (GIT_DIR, GIT_WORK_TREE,
 * GIT_INDEX_FILE), add settings (GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS) or start a program (GIT_EXTERNAL_DIFF).
 * No question on a terminal.
 *
 * `offline`: a call that only reads what is here. In a partial clone git fetches a missing object by itself, through
 * whatever program the project's settings name for its remote. No transport is allowed then.
 */
export function guardedGitEnvironment(base: NodeJS.ProcessEnv, offline = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (!key.startsWith("GIT_") || SETTINGS_FILES.has(key) || (!offline && REMOTE_PROGRAMS.has(key))) env[key] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", ...(offline ? { GIT_ALLOW_PROTOCOL: "none" } : {}) };
}

/** The same for a program that runs git itself (gh): git reads the guard's options from this environment. */
export function guardedGitCallerEnvironment(base: NodeJS.ProcessEnv, disabledHooks: string): NodeJS.ProcessEnv {
  const settings = guardedGitOptions(disabledHooks).filter((_, index) => index % 2 === 1);
  const env: NodeJS.ProcessEnv = { ...guardedGitEnvironment(base), GIT_CONFIG_COUNT: String(settings.length) };
  settings.forEach((setting, index) => {
    const cut = setting.indexOf("=");
    env[`GIT_CONFIG_KEY_${index}`] = setting.slice(0, cut);
    env[`GIT_CONFIG_VALUE_${index}`] = setting.slice(cut + 1);
  });
  return env;
}
