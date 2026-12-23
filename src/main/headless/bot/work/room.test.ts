/**
 * The genuine bubblewrap runs wherever this computer allows it. Where it does not (a container, a build server inside
 * another wall), the arguments are checked and a stand-in runs the command, and the test's name says which one it was.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { shortId } from "../ids.js";
import { Desk } from "./desk.js";
import { BWRAP, room, roomArguments } from "./room.js";

const TASK = "A".repeat(43);
const JOB = shortId("job", TASK);
const genuine = existsSync(BWRAP) && spawnSync(BWRAP, ["--unshare-all", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
  "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "/usr/bin/true"]).status === 0;
const which = genuine ? "in the genuine bubblewrap" : "in a stand-in, since bubblewrap cannot start here";

let root: string;
let jobs: string;
let bwrap: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "room-"));
  jobs = join(root, "jobs");
  new Desk(jobs).open({ task: TASK, round: 0, title: "Count", text: "Count to three.", checks: [], files: [], deliverBy: null });
  bwrap = BWRAP;
  if (genuine) return;
  // Runs what comes after "--" in the job's out folder, so the way in and out can be tried. It walls nothing off.
  bwrap = join(root, "bwrap");
  writeFileSync(bwrap, `#!/bin/bash\nwhile [ "$1" != "--" ]; do shift; done; shift\ncd "${join(jobs, JOB, "out")}" && exec env -i PATH=/usr/bin:/bin "$@"\n`);
  chmodSync(bwrap, 0o700);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const run = async (args: string[], over = {}) => {
  const said: string[] = [];
  return { code: await room({ jobs }, args, { say: line => said.push(line), bwrap, ...over }), said };
};

it(`runs a command that leaves its result in the job's out folder (${which})`, async () => {
  const { code, said } = await run([JOB, "--", "/bin/sh", "-c", "echo three > result.txt"]);
  expect([code, said]).toEqual([0, []]);
  expect(readFileSync(join(jobs, JOB, "out", "result.txt"), "utf8")).toBe("three\n");
  expect((await run([JOB, "--", "/bin/sh", "-c", "exit 7"])).code).toBe(7);
});

it.runIf(genuine)("reaches no network, no home folder, no other job and cannot change the job's text", async () => {
  const outside = join(root, "wallet.key");
  writeFileSync(outside, "a key");
  const script = `(ls /home /root "${root}" "${outside}" 2>&1; cat /job/JOB.md | head -1; echo change >> /job/JOB.md; tail -n +3 /proc/net/dev | cut -d: -f1; env) > seen.txt 2>&1`;
  expect((await run([JOB, "--", "/bin/sh", "-c", script])).code).toBe(0);
  const seen = readFileSync(join(jobs, JOB, "out", "seen.txt"), "utf8");
  expect(seen).toContain("# Count");
  expect(seen).not.toContain("a key");
  expect(seen.match(/No such file or directory/g)?.length).toBeGreaterThanOrEqual(3);
  expect(seen).toMatch(/Read-only file system/);
  expect(seen).not.toMatch(/eth|wlan|enp/);
  expect(seen).not.toMatch(/AGENC|DBUS|DISPLAY/);
  expect(readFileSync(join(jobs, JOB, "JOB.md"), "utf8")).not.toContain("change");
});

it("opens nothing of the computer to the command but the system's programs and this one job", () => {
  const folder = join(jobs, JOB);
  const args = roomArguments(folder, ["node", "count.mjs"], path => path === "/etc/alternatives");
  expect(args.slice(-3)).toEqual(["--", "node", "count.mjs"]);
  expect(args).toEqual(expect.arrayContaining(["--unshare-all", "--die-with-parent", "--new-session", "--clearenv"]));
  expect(args).not.toContain("--share-net");
  const shared = args.flatMap((part, i) => /^--(ro-)?bind$/.test(part) ? [[part, args[i + 1]]] : []);
  expect(shared).toEqual([["--ro-bind", "/usr"], ["--ro-bind", "/etc/alternatives"], ["--ro-bind", join(folder, "JOB.md")], ["--ro-bind", join(folder, "in")], ["--bind", join(folder, "out")]]);
});

it("stops a command that never ends", async () => {
  const { code, said } = await run([JOB, "--", "/bin/sleep", "30"], { limitMs: 300 });
  expect([code, said]).toEqual([124, ["The command took too long and was stopped."]]);
});

it("leaves no link that leads out of the job", async () => {
  const outside = join(root, "wallet.key"), out = join(jobs, JOB, "out");
  writeFileSync(outside, "a key");
  const script = `echo three > result.txt; mkdir deep closed; ln -s "${outside}" note.txt; ln -s ../../../wallet.key near.txt; ln -s /etc deep/etc
    ln -s later.txt later; ln -s "${root}/none" closed/none; chmod 0 closed
    ln -s ../result.txt deep/same.txt; ln -s /usr/bin/env tool; ln -s /job/in given; ln -s /job/../etc round`;
  const { code, said } = await run([JOB, "--", "/bin/sh", "-c", script]);
  expect([code, said]).toEqual([0, ["6 links in the out folder led out of this job and were removed."]]);
  expect(readdirSync(out, { recursive: true }).sort()).toEqual(["closed", "deep", "deep/same.txt", "given", "result.txt", "tool"]);
  expect(readFileSync(join(out, "deep/same.txt"), "utf8")).toBe("three\n");
  expect(readFileSync(outside, "utf8")).toBe("a key");
});

it("leaves none either when the command took too long or the program was asked to end", async () => {
  const note = join(jobs, JOB, "out", "note.txt"), command = [JOB, "--", "/bin/sh", "-c", `ln -s "${root}" note.txt; exec sleep 30`];
  const removed = "1 link in the out folder led out of this job and was removed.";
  expect(await run(command, { limitMs: 1_000 })).toEqual({ code: 124, said: ["The command took too long and was stopped.", removed] });
  const running = run(command);
  await expect.poll(() => lstatSync(note, { throwIfNoEntry: false })?.isSymbolicLink(), { timeout: 5_000 }).toBe(true);
  process.emit("SIGTERM");
  expect(await running).toEqual({ code: 143, said: [removed] });
  expect(lstatSync(note, { throwIfNoEntry: false })).toBeUndefined();
});

it("runs nothing without the wall, without a job and without a command", async () => {
  const mark = join(jobs, JOB, "out", "ran");
  const touch = ["--", "/usr/bin/touch", mark];
  expect(await run([JOB, ...touch], { bwrap: join(root, "none") })).toEqual({ code: 69, said: ["This computer has no bubblewrap, so there is no closed room to run a command in."] });
  expect((await run(["job-00000000", ...touch])).code).toBe(64);
  expect((await run(["../wallet", ...touch])).code).toBe(64);
  expect((await run([JOB, "/usr/bin/touch", mark])).code).toBe(64);
  expect((await run([JOB, "--"])).code).toBe(64);
  expect(existsSync(mark)).toBe(false);
});
