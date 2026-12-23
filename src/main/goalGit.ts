/**
 * How the app runs git for the commits it makes for a Goal: the first commit
 * of a folder that was not a repository (goalInitRepo.ts) and the Apply's
 * merge (goalApply.ts). Both are the person's when their git settings name
 * them and AgenC's otherwise, and neither takes a repository, an identity or
 * a setting from the caller's GIT_* variables (gitConfigGuard.ts).
 */
import { devNull } from "node:os";
import { guardedGitEnvironment, guardedGitOptions, projectGitSettings, type ProjectGitSettings } from "./gitConfigGuard.js";

export type RunCommand = (
  file: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
) => Promise<{ readonly stdout: string }>;

/**
 * git in one folder, guarded (gitConfigGuard.ts). The project's own hooks run only with `hooks`, which the caller
 * gives for a project the person trusts: an agent can write a hook, but not Core's list of trusted projects.
 * `offline` is for calls that only read (guardedGitEnvironment), and for a project whose settings change how git
 * reaches a remote, with the options that put those back (`without`).
 */
export function gitIn(
  dir: string,
  run: RunCommand,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: { readonly hooks?: boolean; readonly offline?: boolean; readonly without?: readonly string[] } = {},
): (args: readonly string[]) => Promise<{ readonly stdout: string }> {
  const env = guardedGitEnvironment(baseEnv, options.offline);
  const guard = [...guardedGitOptions(options.hooks === true ? null : devNull), ...(options.without ?? [])];
  return (args) => run("git", ["--no-pager", ...guard, "-C", dir, ...args], { env });
}

/** What this project's own settings do to a git that runs there (gitConfigGuard.ts). Asked before git reads or writes its files. */
export async function settingsIn(git: (args: readonly string[]) => Promise<{ readonly stdout: string }>): Promise<ProjectGitSettings> {
  return projectGitSettings((await git(["config", "--list", "--show-scope", "-z"])).stdout);
}

/**
 * Only the identity the person's git settings give. Without it git makes one
 * up from the login and the host name: whether it can depends on what the host
 * name resolves to, and the result would put the machine's network name into
 * a history the person may publish.
 */
export const CONFIGURED_IDENTITY_ONLY: readonly string[] = ["-c", "user.useConfigOnly=true"];

/** Who signs a Goal's commit when the person's git settings name no one. */
export const AGENC_IDENTITY: readonly string[] = ["-c", "user.name=AgenC", "-c", "user.email=agenc@localhost"];
