/**
 * The room: run one command for a job where it can reach nothing but that job. `agenc-market room <job> -- <command>`
 *
 * bubblewrap gives the command its own view of the computer: the system's programs, the job's text and files to read,
 * the job's `out` folder to write, an empty /tmp, and nothing else. No network, no home folder, no other program, so
 * neither the wallet nor another bot's work is within its reach. For the bot to count, convert or check something with
 * Node.js or Python without running a stranger's words on the open computer.
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, unlinkSync } from "node:fs";
import { join, resolve as absolute } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { BotPaths } from "../contract.js";
import { COMMAND } from "../words.js";
import { Desk } from "./desk.js";

export const BWRAP = "/usr/bin/bwrap";
export const ROOM_MS = 10 * 60_000;

/** The bubblewrap arguments for `command`. Nothing of the caller's environment goes in. */
export function roomArguments(folder: string, command: readonly string[], has: (path: string) => boolean = existsSync): string[] {
  const system = ["/etc/alternatives", "/etc/ld.so.cache", "/etc/localtime"].filter(has).flatMap(path => ["--ro-bind", path, path]);
  return ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    ...system, "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--dir", "/job", "--ro-bind", join(folder, "JOB.md"), "/job/JOB.md", "--ro-bind", join(folder, "in"), "/job/in", "--bind", join(folder, "out"), "/job/out",
    "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
    "--chdir", "/job/out", "--", ...command];
}

const below = (path: string, place: string) => path === place || path.startsWith(place + "/");

/** Whether a link leads to something the command could not see itself. In the room /job is the job. Out here there is no such folder. */
function leadsOut(link: string, folder: string): boolean {
  if (below(absolute(link, "..", readlinkSync(link)), "/job")) return existsSync("/job");
  try { return ![realpathSync(folder), "/usr"].some(place => below(realpathSync(link), place)); } catch { return true; }
}

/**
 * The bot goes on with `out` on the open computer, where every program follows a link. So no link that leads out of the
 * job stays in it. Returns how many went.
 */
export function dropLinks(folder: string, dir = join(folder, "out")): number {
  let gone = 0;
  const { mode } = lstatSync(dir);
  if ((mode & 0o700) !== 0o700) chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) gone += dropLinks(folder, path);
    else if (entry.isSymbolicLink() && leadsOut(path, folder)) { unlinkSync(path); gone += 1; }
  }
  return gone;
}

/** What asks this program to end, and the code it ends with then. */
const STOPS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
/** So long after the command a program it left behind can still be on its way out. */
const LEFT_MS = 200;

export interface RoomIo { say?(line: string): void; bwrap?: string; limitMs?: number }

/** Returns the command's exit code, or 64 for a wrong call, 69 when this computer has no bubblewrap, 124 when the time ran out. */
export async function room(paths: Pick<BotPaths, "jobs">, args: readonly string[], io: RoomIo = {}): Promise<number> {
  const say = io.say ?? ((line: string) => void process.stderr.write(line + "\n"));
  const [job, rule, ...command] = args;
  const usage = `Use: ${COMMAND} room <job> -- <command>`;
  if (job === undefined || rule !== "--" || command.length === 0) { say(usage); return 64; }
  let folder: string;
  try {
    folder = new Desk(paths.jobs).folder(job);
    if (![folder, join(folder, "in"), join(folder, "out")].every(dir => lstatSync(dir).isDirectory()) || !lstatSync(join(folder, "JOB.md")).isFile()) throw new Error();
  } catch { say("There is no such job on the desk. Ask market_work for the job first."); return 64; }
  const bwrap = io.bwrap ?? BWRAP;
  // Without the wall there is no room. The command is never run on the open computer instead.
  if (!existsSync(bwrap)) { say("This computer has no bubblewrap, so there is no closed room to run a command in."); return 69; }
  const child = spawn(bwrap, roomArguments(folder, command), { stdio: "inherit", env: {} });
  let ended: number | null = null;
  const end = (code: number) => { ended ??= code; child.kill("SIGKILL"); };
  const stops = Object.entries(STOPS).map(([signal, code]) => [signal, () => end(code)] as const);
  for (const [signal, stop] of stops) process.on(signal, stop);
  const timer = setTimeout(() => end(124), io.limitMs ?? ROOM_MS);
  try {
    const code = await new Promise<number | null>(resolve => {
      child.once("error", () => resolve(null));
      child.once("exit", code => resolve(code ?? 1));
    });
    clearTimeout(timer);
    if (code === null) { say("The closed room could not be started."); return 69; }
    if (ended === 124) say("The command took too long and was stopped.");
    await pause(LEFT_MS);
    const gone = dropLinks(folder);
    if (gone > 0) say(`${gone === 1 ? "1 link" : `${gone} links`} in the out folder led out of this job and ${gone === 1 ? "was" : "were"} removed.`);
    return ended ?? code;
  } catch {
    say("The out folder could not be looked through for links that lead out of this job. Do not open what is in it.");
    return 1;
  } finally {
    clearTimeout(timer);
    for (const [signal, stop] of stops) process.off(signal, stop);
  }
}
