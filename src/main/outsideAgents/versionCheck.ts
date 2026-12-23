/**
 * Asks an agent's CLI for its version inside Desktop's wall, as its sign-in check runs (signInState.ts): from an empty
 * folder of its own, with the environment its chats get. An agent's own folder can hold its program (Claude Code updates
 * itself in ~/.local/share/claude) and its chats write that folder, so where a wall is to be had Desktop starts it in one
 * only.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bubblewrapCommand, checkPlan, confinementAvailable, outsideAgentEnv, seatbeltCommand } from "./confinement.js";
import type { HarnessId } from "./harnesses.js";
import type { OutsideAgentLauncherDeps } from "./launcher.js";
import { runPiped } from "./ownSession.js";

type CheckDeps = Pick<OutsideAgentLauncherDeps, "home" | "userDataPath" | "walletSocketDir" | "extraDenied" | "placeEnv" | "tmpRoot" | "platform" | "uid" | "confinementToolForTests"> & {
  /** Runs a program to its end. Default: runPiped (a session of its own on macOS). Tests replace it. */
  readonly execute?: typeof runPiped;
};

let started = false;

/**
 * Whether a wall starts on this computer. On Linux bubblewrap can be installed and not be let (an Ubuntu without AgenC's
 * AppArmor profile), so it is tried until it did once: with a program of the system's, and with nothing an agent can change.
 */
export async function wallStarts(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const wall = platform === "win32" ? null : confinementAvailable(platform);
  if (wall === null || !wall.ok) return false;
  if (platform !== "linux" || started) return true;
  const run = await runPiped(wall.tool, ["--unshare-pid", "--ro-bind", "/", "/", "--proc", "/proc", "--", "/usr/bin/true"],
    { cwd: "/", env: {}, timeoutMs: 10_000, maxBuffer: 1024 });
  started = run.code === 0;
  // One that is only slow was not refused.
  return started || run.timedOut;
}

/** What the CLI prints for `args` (its version option): its output, or what it said on stderr when that was all. */
export async function versionInWall(deps: CheckDeps, harness: HarnessId, file: string, args: readonly string[], baseEnv: NodeJS.ProcessEnv,
  timeoutMs = 10_000): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const wall = (deps.confinementToolForTests ?? confinementAvailable)(platform);
  if (!wall.ok) throw new Error(wall.reason);
  const dir = await mkdtemp(join(deps.tmpRoot, "agenc-version-"));
  try {
    const plan = checkPlan(deps, harness, dir, baseEnv);
    const confined = platform === "darwin" ? seatbeltCommand(plan, { file, args }, join(dir, "agenc-outside-agent.sb"))
      : bubblewrapCommand(plan, { file, args }, { bwrap: wall.tool });
    for (const item of confined.files) await writeFile(join(dir, item.name), item.content, { mode: 0o600 });
    const run = await (deps.execute ?? runPiped)(confined.file, confined.args,
      { cwd: dir, env: outsideAgentEnv(baseEnv, harness), timeoutMs, maxBuffer: 64 * 1024, stderr: true });
    if (run.code !== 0 || run.timedOut || run.overflow) throw new Error("The agent did not say its version.");
    return run.stdout.trim().length > 0 ? run.stdout : run.stderr ?? "";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
