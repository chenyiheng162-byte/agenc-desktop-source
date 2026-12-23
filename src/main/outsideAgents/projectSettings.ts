/**
 * What a project brings of its own for Claude Code: a `.claude` folder (settings, hooks, agents, commands, skills) and
 * a `.mcp.json`. They can name commands that run without a question. In its own screen Claude Code asks about a folder
 * before it uses them. A chat runs `claude -p`, which does not ask: its --help says to use it only in folders you
 * trust. So Desktop asks when such a chat is made, once for each project, and until the person has said yes, here or
 * in Claude Code itself, Claude Code runs there with the person's own settings only (`chatArgs`).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface ProjectSettings {
  /** Where the answer belongs: the project's main checkout, or the folder itself where there is none. */
  readonly project: string;
  /** It brings settings of its own. */
  readonly own: boolean;
  /** It brings MCP servers of its own (`.mcp.json`). */
  readonly servers: boolean;
  /** The person said yes to them, here or in Claude Code. */
  readonly trusted: boolean;
}

export interface ProjectSettingsOptions {
  readonly home: string;
  /** Where Claude Code keeps its own answers (`.claude.json`). Default: the home folder. */
  readonly claudeConfigDir?: string | undefined;
  /** Desktop's own list of projects the person said yes to (0600). */
  readonly storePath: string;
}

function present(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

/** A folder and the ones above it, nearest first. */
function* upFrom(folder: string): Generator<string> {
  for (let at = folder; ; at = dirname(at)) {
    yield at;
    if (at === dirname(at)) return;
  }
}

/**
 * The main checkout of a linked worktree: its `.git` file names a record in the repository, and only a record that
 * names this folder back counts. Any other folder is its own.
 */
function mainCheckout(top: string): string {
  try {
    const named = /^gitdir: ([^\r\n]+)/.exec(readFileSync(join(top, ".git"), "utf8"))?.[1];
    if (named === undefined) return top;
    const record = resolve(top, named);
    const back = resolve(record, readFileSync(join(record, "gitdir"), "utf8").trim());
    if (realpathSync(back) !== realpathSync(join(top, ".git"))) return top;
    const repository = realpathSync(resolve(record, readFileSync(join(record, "commondir"), "utf8").trim()));
    return basename(repository) === ".git" ? dirname(repository) : top;
  } catch { return top; }
}

export class ClaudeProjectSettings {
  constructor(private readonly options: ProjectSettingsOptions) {}

  /** `cwd` with its links resolved, as a chat's folder is. */
  read(cwd: string): ProjectSettings {
    // The home folder's own .claude is the person's, and a checkout there says nothing about the folders below it.
    const inside: string[] = [];
    let top: string | null = null;
    for (const at of upFrom(cwd)) {
      if (at === this.options.home) break;
      inside.push(at);
      if (present(join(at, ".git"))) { top = at; break; }
    }
    const folders = top === null ? inside.slice(0, 1) : inside;
    const project = top === null ? cwd : mainCheckout(top);
    const servers = folders.some(at => present(join(at, ".mcp.json")));
    const own = servers || folders.some(at => present(join(at, ".claude")));
    return { project, own, servers, trusted: own && (this.#kept().includes(project) || this.#claudeTrusts([cwd, project])) };
  }

  /** The person said yes: this project's settings are used from now on. */
  allow(cwd: string): void {
    this.#keep([this.read(cwd).project]);
  }

  /**
   * Once, with the first version that asks: the folders of the chats Claude Code already ran in. Their settings were
   * used there, and those chats go on as they were.
   */
  adopt(folders: readonly string[]): void {
    if (existsSync(this.options.storePath)) return;
    this.#keep(folders.flatMap(folder => {
      try { return [this.read(realpathSync(folder)).project]; } catch { return []; }
    }));
  }

  /** Claude Code's own answer for a folder or one above it, which is how it reads them. */
  #claudeTrusts(folders: readonly string[]): boolean {
    try {
      const { projects } = JSON.parse(readFileSync(join(this.options.claudeConfigDir ?? this.options.home, ".claude.json"), "utf8")) as
        { projects?: Record<string, { hasTrustDialogAccepted?: unknown } | null> };
      return folders.some(folder => [...upFrom(folder)].some(at => Object.hasOwn(projects ?? {}, at) && projects![at]?.hasTrustDialogAccepted === true));
    } catch { return false; }
  }

  #kept(): readonly string[] {
    try {
      const kept = JSON.parse(readFileSync(this.options.storePath, "utf8")) as { projects?: unknown };
      return Array.isArray(kept.projects) ? kept.projects.filter((project): project is string => typeof project === "string") : [];
    } catch { return []; }
  }

  #keep(projects: readonly string[]): void {
    mkdirSync(dirname(this.options.storePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.options.storePath}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: 1, projects: [...new Set([...this.#kept(), ...projects])] }), { mode: 0o600 });
    renameSync(temporary, this.options.storePath);
  }
}

/** The question before a new chat, and its three answers in order. */
export function projectSettingsQuestion(project: string): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  return {
    message: "Use this project's own Claude Code settings?",
    detail: `${basename(project)} brings settings for Claude Code. They can run commands on this computer without asking you. Use them only if you trust this project.`,
    buttons: ["Use them", "Start without them", "Cancel"],
    defaultId: 1,
    cancelId: 2,
  };
}
