import { execFile } from "node:child_process";
import { readFileSync, renameSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveDaemonSocketPath } from "../../vendor/agenc-sdk/index.js";

/**
 * Core's record (`daemon-runtime.json`, `daemon.pid`) stays in its folder when
 * the computer restarts, and the system can give the recorded process number to
 * another program. Core 6a286a6a then refuses `daemon start`, `restart` and
 * `stop` for as long as that program runs (seen on a Mac on 2026-12-21, with the
 * command line's Core). The app stays without agents and nothing in it helps.
 *
 * Before the app starts its own Core it moves such a record aside. The recorded
 * Core counts as gone only when both hold: the process with that number started
 * at another time, and nothing accepts on the folder's control socket. The time
 * alone does not decide, because macOS prints it in local time and it changes
 * with the time zone. Whatever cannot be read leaves the record to Core. The
 * other program is never contacted or signalled.
 *
 * Only `<userData>/core` is the app's own. A configured AGENC_HOME, or
 * `~/.agenc` in a development copy, can belong to somebody else's Core. The
 * version without a window has a folder of its own and talks to Core over
 * pipes. Core decides there itself, by the same start time (63d1cc125).
 */
export async function moveLeftoverCoreRecord(home: string, userData: string | undefined): Promise<boolean> {
  if (userData === undefined || home !== join(userData, "core")) return false;
  const file = join(home, "daemon-runtime.json");
  const pidFile = join(home, "daemon.pid");
  try {
    const record = readFileSync(file, "utf8");
    const { pid, processStart, transport } = JSON.parse(record) as { pid?: unknown; processStart?: unknown; transport?: unknown };
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 1 || typeof processStart !== "string" || transport !== undefined) return false;
    const start = await readProcessStart(pid);
    if (start === null || start === processStart || kindOf(start) !== kindOf(processStart)) return false;
    if (!await nothingAccepts(resolveDaemonSocketPath({ AGENC_HOME: home }))) return false;
    // Another start may have written a record of its own meanwhile.
    if (readFileSync(file, "utf8") !== record) return false;
    if (readPid(pidFile) === pid) renameSync(pidFile, `${pidFile}.left-behind`);
    renameSync(file, `${file}.left-behind`);
    return true;
  } catch {
    // No record, or one that cannot be read or moved: Core says what is wrong.
    return false;
  }
}

/** When this process started, in the words Core records (its daemon-instance-identity.ts), or null. */
async function readProcessStart(pid: number): Promise<string | null> {
  if (process.platform === "linux") {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/u)[19];
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return ticks !== undefined && /^\d+$/u.test(ticks) && boot.length > 0 ? `linux:${boot}:${ticks}` : null;
  }
  if (process.platform === "darwin") {
    const { stdout } = await promisify(execFile)("/bin/ps", ["-o", "lstart=", "-p", String(pid)],
      { cwd: "/", env: { LANG: "C", LC_ALL: "C", PATH: "/usr/bin:/bin" }, timeout: 5_000 });
    const started = stdout.trim();
    return started.length > 0 ? `darwin-lstart-seconds:${started}` : null;
  }
  return null;
}

const kindOf = (start: string): string => start.slice(0, start.indexOf(":"));

function readPid(file: string): number | null {
  try {
    return Number(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** True only when the socket is gone or refuses. Any other answer can be a Core. */
function nothingAccepts(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const end = (nothing: boolean): void => {
      socket.destroy();
      resolve(nothing);
    };
    socket.setTimeout(2_000, () => end(false));
    socket.once("connect", () => end(false));
    socket.once("error", (error: NodeJS.ErrnoException) => end(error.code === "ENOENT" || error.code === "ECONNREFUSED"));
  });
}
