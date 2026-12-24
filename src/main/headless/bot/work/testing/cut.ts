/**
 * A program of its own for tests of a cut: it runs a command for a job, or looks through the folders as a start of AgenC does.
 * With 3 it is killed right after its third change to a file or a folder, with -3 the disk is full at that one change. With 0
 * nothing happens. It ends with 100 when it made fewer changes.
 *
 *   node cut.mjs <n> run <folder of the job> <bubblewrap> <command>
 *   node cut.mjs <n> start <folder of all jobs>
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { jobPlace, lookThroughAll, runInRoom } from "../room.js";

const [n, what, folder, bwrap, command] = process.argv.slice(2) as [string, string, string, string, string];
const makeFolder = fs.mkdirSync;
const full = n.startsWith("-");
let left = Math.abs(Number(n));
for (const name of ["chmodSync", "mkdirSync", "renameSync", "rmdirSync", "rmSync", "symlinkSync", "unlinkSync"] as const) {
  const change = fs[name] as (...given: unknown[]) => unknown;
  Object.assign(fs, { [name]: (...given: unknown[]) => {
    const now = --left === 0;
    if (now && full) throw Object.assign(new Error(`ENOSPC: no space left on device, ${name}`), { code: "ENOSPC" });
    const answer = change(...given);
    if (now) process.kill(process.pid, "SIGKILL");
    return answer;
  } });
}
syncBuiltinESMExports();

// What a bot writes meanwhile, once the command says that it is ready.
const onOutput = (part: Buffer) => {
  if (!part.includes("ready") || fs.existsSync(join(folder, "begun"))) return;
  fs.writeFileSync(join(folder, "begun"), "");
  makeFolder(join(folder, "out", "both"));
  for (const path of ["out/own.txt", "out/old.txt", "out/both/own.txt", "work/own.txt"]) fs.writeFileSync(join(folder, path), "the bot's");
};
let code = 0;
if (what === "start") lookThroughAll(folder);
else ({ code } = await runInRoom(jobPlace(folder), ["/bin/sh", "-c", command], { bwrap, onOutput }));
process.exit(left > 0 ? 100 : code);
