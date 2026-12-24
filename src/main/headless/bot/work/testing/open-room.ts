/**
 * A room without walls, for tests of what goes into it and comes out: the command runs in the folder `work` of its place on
 * this computer. What the walls hold is tried in room.test.ts.
 *
 *   vi.mock("./room.js", async original => ({ ...await original<object>(), runInRoom: (await import("./testing/open-room.js")).openRoom }));
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { Place, RoomEnd, RoomOptions } from "../room.js";

/** For a program in the place of bubblewrap, in bash: goes to the work folder that the arguments name, and leaves only the command of them. */
export const TO_COMMAND = `while [ "$1" != "--" ]; do [ "$1 $3" = "--bind /job/work" ] && work=$2; shift; done; shift; cd "$work"`;

/** What was asked of the room, the newest last. */
export const asked: { place: Place; command: readonly string[]; packages: boolean }[] = [];
/** What the next room says in place of its own word. An error: it could not look through what the command left. */
let instead: Partial<RoomEnd> | Error | null = null;
export const next = (end: Partial<RoomEnd> | Error): void => { instead = end; };

export async function openRoom(place: Place, command: readonly string[], { packages = false, limitMs = 10 * 60_000, signal, onOutput }: RoomOptions = {}): Promise<RoomEnd> {
  asked.push({ place, command, packages });
  const end = instead;
  instead = null;
  if (end instanceof Error) throw end;
  if (end?.why === "no-room") { onOutput?.(Buffer.from("bwrap: No permissions to create a new namespace\n")); return { code: 69, why: "no-room", gone: 0 }; }
  mkdirSync(place.write.work!, { recursive: true, mode: 0o700 });
  // Its own group, so that what the command left behind ends too.
  const child = spawn(command[0]!, command.slice(1), { cwd: place.write.work!, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
  let why: RoomEnd["why"] = "ended";
  const stop = (reason: RoomEnd["why"]) => { if (why === "ended") why = reason; try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it is gone */ } };
  const timer = setTimeout(() => stop("time"), limitMs), asks = () => stop("stopped");
  signal?.addEventListener("abort", asks, { once: true });
  if (signal?.aborted) asks();
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => onOutput?.(part));
  const code = await new Promise<number>((resolve, reject) => { child.once("error", reject); child.once("close", code => resolve(code ?? 137)); });
  clearTimeout(timer);
  signal?.removeEventListener("abort", asks);
  if (end?.advice) onOutput?.(Buffer.from(`\n${end.advice}\n`));
  return { code, why, gone: 0, ...end };
}
