/**
 * What Desktop keeps beside its own folder, seen from inside an outside agent's wall: every chat gets its own folder
 * there and none of the others, on macOS and Linux, whichever agent it is and however it writes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobWorktrees, jobsFolder } from "../delegation/jobWorktree.js";
import { assertProjectAllowed, besideUserData, bubblewrapCommand, deniedPaths, desktopFolders, desktopHermesRoot, seatbeltCommand,
  type ConfinementPlan } from "./confinement.js";
import { FakeProcess } from "./chat/fakeProcess.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { OutsideAgentLauncher, writePrivate } from "./launcher.js";
import { makePrivateChatFolder, outsideWorktreesFolder, privateChatsRoot } from "./privateChats.js";
import { linuxAccess, macAccess, macAllows, type Access } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const AGENTS = Object.keys(HARNESSES) as HarnessId[];
const git = { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.invalid" };

/**
 * A made-up home with Desktop's folders as the app lays them out, under the checkout: the Linux wall replaces the
 * temporary folder as a whole, which would hide what is tested here.
 */
function home() {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "wall-places-")));
  cleanup.push(at);
  const appData = join(at, "Library", "Application Support");
  const userData = join(appData, "AgenC");
  const chats = privateChatsRoot(userData);
  const jobs = jobsFolder(userData);
  const trees = outsideWorktreesFolder(appData);
  const project = join(at, "project");
  for (const folder of [project, userData, join(desktopHermesRoot(userData), "oa-h"), join(jobs, "disabled-hooks"), join(jobs, "worktrees", "job-one", "src"),
    join(jobs, "worktrees", "job-two"), join(trees, "fix-one"), join(trees, "fix-two")]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const chatOne = makePrivateChatFolder(chats, "oa-one");
  const chatTwo = makePrivateChatFolder(chats, "oa-two");
  return { at, appData, userData, chats, jobs, trees, project, chatOne, chatTwo };
}

function plan(h: ReturnType<typeof home>, cwd: string, extra: Partial<ConfinementPlan> = {}): ConfinementPlan {
  return { harness: "claude-code", home: h.at, cwd, userDataPath: h.userData, walletSocketDir: join(h.at, "wallet"), configDir: join(h.at, "config"),
    worktreesRoot: h.trees, uid: process.getuid?.() ?? 0, ...extra };
}

/** What a path is in this launch's wall, on both systems. */
function inWall(of: ConfinementPlan) {
  const profile = seatbeltCommand(of, { file: "/bin/sh", args: [] }, "/private/tmp/p.sb").files[0]!.content;
  const { args } = bubblewrapCommand({ ...of, privateHome: undefined }, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] });
  return { profile, args, access: (path: string): { mac: Access; linux: Access } => ({ mac: macAccess(profile, path), linux: linuxAccess(args, path) }) };
}
const both = (access: Access) => ({ mac: access, linux: access });

describe("what Desktop keeps beside its own folder", () => {
  it.each(AGENTS)("is closed as a whole to %s working in a project of the person's", harness => {
    const h = home();
    const wall = inWall(plan(h, h.project, { harness }));
    for (const place of [h.userData, h.chats, h.jobs, h.trees, desktopHermesRoot(h.userData)]) {
      for (const path of [place, join(place, "made-later", "notes.txt")]) expect([path, wall.access(path)]).toEqual([path, both("none")]);
      expect(macAllows(wall.profile, "network-outbound", join(place, "some.sock"))).toBe(false);
    }
    expect(wall.access(join(h.project, "a.txt"))).toEqual(both("write"));
  });

  it.each([["everywhere", "claude-code"], ["project", "claude-code"], ["project", "codex"], ["project", "pi"]] as const)(
    "gives a chat its own folder back and no other (writes %s, %s)", (writes, harness) => {
      const h = home();
      const others = [h.chats, h.chatOne, h.chatTwo, join(h.jobs, "disabled-hooks"), join(h.jobs, "worktrees"), join(h.jobs, "worktrees", "job-one"),
        join(h.jobs, "worktrees", "job-two"), h.trees, join(h.trees, "fix-one"), join(h.trees, "fix-two"), h.userData, desktopHermesRoot(h.userData)];
      for (const own of [h.chatOne, join(h.jobs, "worktrees", "job-one"), join(h.trees, "fix-one")]) {
        const of = plan(h, own, { harness, writes });
        expect(() => assertProjectAllowed(of)).not.toThrow();
        const wall = inWall(of);
        expect(wall.access(join(own, "sub", "file.txt"))).toEqual(both("write"));
        // Its own servers in it answer; the names of the folders above it can be looked up, not listed.
        expect(macAllows(wall.profile, "network-outbound", join(own, "dev.sock"))).toBe(true);
        for (const other of others.filter(path => path !== own)) {
          const file = own.startsWith(`${other}/`) ? join(other, "other.txt") : join(other, "file.txt");
          expect([own, file, wall.access(file)]).toEqual([own, file, both("none")]);
          expect(macAllows(wall.profile, "file-read-data", other)).toBe(false);
          expect(macAllows(wall.profile, "file-read-metadata", other)).toBe(own.startsWith(`${other}/`));
          expect(macAllows(wall.profile, "network-outbound", join(other, "dev.sock"))).toBe(false);
        }
        // A name that only starts like its own is another folder.
        expect(wall.access(`${own}-other/file.txt`)).toEqual(both("none"));
      }
    });

  it("writes only the project when the chat works in a folder of its worktree and asks no one, and reads the rest of that worktree", () => {
    const h = home();
    const tree = join(h.jobs, "worktrees", "job-one");
    const wall = inWall(plan(h, join(tree, "src"), { harness: "codex" }));
    expect(wall.access(join(tree, "src", "a.ts"))).toEqual(both("write"));
    expect(wall.access(join(tree, "package.json"))).toEqual(both("read"));
    expect(wall.access(join(h.jobs, "worktrees", "job-two", "a.ts"))).toEqual(both("none"));
  });

  it("starts in a chat's own folder only, never in the places that hold them or in another profile's", () => {
    const h = home();
    for (const cwd of [h.chats, h.jobs, join(h.jobs, "worktrees"), join(h.jobs, "disabled-hooks"), h.trees, h.userData]) {
      expect(() => assertProjectAllowed(plan(h, cwd)), cwd).toThrow("This folder holds private files");
    }
    // A run with a profile of its own (--user-data-dir): the usual profile's chats and jobs stay closed to it.
    const test = { userDataPath: join(h.at, "test-profile"), extraDenied: desktopFolders(h.appData) };
    expect(() => assertProjectAllowed(plan(h, h.chatOne, test))).toThrow("This folder holds private files");
    const wall = inWall(plan(h, h.project, test));
    for (const path of [h.chatOne, join(h.jobs, "worktrees", "job-one"), h.userData]) expect([path, wall.access(join(path, "f"))]).toEqual([path, both("none")]);
    // The worktrees are shared by all profiles: a chat's own one opens there too.
    expect(inWall(plan(h, join(h.trees, "fix-one"), test)).access(join(h.trees, "fix-one", "f"))).toEqual(both("write"));
  });

  it("names every folder of Desktop's own in the app data folder, whichever profile runs", () => {
    const h = home();
    mkdirSync(join(h.appData, "AgenC Later Edition"));
    mkdirSync(join(h.appData, "Another App"));
    const folders = desktopFolders(h.appData);
    for (const name of ["AgenC", "Electron"]) expect(folders).toEqual(expect.arrayContaining([join(h.appData, name), ...besideUserData(join(h.appData, name))]));
    expect(folders).toEqual(expect.arrayContaining([h.trees, join(h.appData, "AgenC Later Edition")]));
    expect(folders).not.toContain(join(h.appData, "Another App"));
    expect(desktopFolders(join(h.at, "nowhere"))).toContain(join(h.at, "nowhere", "AgenC-chats"));
  });

  it("gives a job's worktree the repository it was made from when that lies in a chat's folder, and only one that names it back", async () => {
    const h = home();
    const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...git, HOME: h.at }, encoding: "utf8" });
    run(h.chatOne, "init", "-q");
    writeFileSync(join(h.chatOne, "a.txt"), "a\n");
    run(h.chatOne, "add", "a.txt");
    run(h.chatOne, "commit", "-qm", "first");
    const job = await new JobWorktrees({ storageDirectory: h.jobs, env: { ...git, HOME: h.at } }).create(h.chatOne, "job_linked");
    expect(readFileSync(join(job.path, ".git"), "utf8")).toContain(join(h.chatOne, ".git", "worktrees"));
    for (const [writes, repository] of [["everywhere", "write"], ["project", "read"]] as const) {
      const wall = inWall(plan(h, job.path, { writes }));
      expect(wall.access(join(h.chatOne, ".git", "HEAD"))).toEqual(both(repository));
      expect(wall.access(join(h.chatOne, "a.txt"))).toEqual(both("none"));
      expect(wall.access(join(h.chatTwo, "b.txt"))).toEqual(both("none"));
      expect(wall.access(join(job.path, "a.txt"))).toEqual(both("write"));
    }
    // A worktree file that names a repository which does not know it opens nothing.
    const tree = join(h.jobs, "worktrees", "job-two");
    writeFileSync(join(tree, ".git"), `gitdir: ${join(h.chatOne, ".git", "worktrees", "job-linked")}\n`);
    expect(inWall(plan(h, tree)).access(join(h.chatOne, ".git", "HEAD"))).toEqual(both("none"));
  });

  it("keeps the wall's own checks of a folder a chat gets: its own is taken, the place that holds them and what else is private are not", () => {
    const h = home();
    const launcher = launcherFor(h, "darwin", () => new FakeProcess());
    for (const folder of [h.chatOne, join(h.trees, "fix-one"), join(h.trees, "not-made-yet"), join(h.jobs, "worktrees", "job-one"), h.project]) {
      expect(() => launcher.checkWorktreePath("codex", folder), folder).not.toThrow();
    }
    for (const folder of [h.chats, h.trees, h.jobs, join(h.jobs, "worktrees"), join(h.jobs, "disabled-hooks"), h.userData, h.appData, h.at]) {
      expect(() => launcher.checkWorktreePath("codex", folder), folder).toThrow("private agent folders");
    }
  });

  it("makes Desktop's own folders before a Linux chat starts, so one first used later is covered too", async () => {
    const h = home();
    for (const folder of [h.chats, h.jobs, h.trees, desktopHermesRoot(h.userData)]) rmSync(folder, { recursive: true });
    const runs: Array<readonly string[]> = [];
    const launcher = launcherFor(h, "linux", (_file, args) => { runs.push(args); return new FakeProcess(); });
    await launcher.spawnChat({ harness: "claude-code", cwd: h.project });
    launcher.dispose();
    for (const folder of [h.chats, h.jobs, h.trees, desktopHermesRoot(h.userData)]) {
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      expect(linuxAccess(runs[0]!, join(folder, "made-later"))).toBe("none");
    }
  });
});

/** The launcher as the app builds it, with this computer's wall tool named and only the CLI's start replaced. */
function launcherFor(h: ReturnType<typeof home>, platform: NodeJS.Platform, spawnPiped: (file: string, args: readonly string[]) => FakeProcess) {
  const sockets = realpathSync(mkdtempSync(join(tmpdir(), "wall-places-socket-")));
  cleanup.push(sockets);
  return new OutsideAgentLauncher({
    marketOnlyBinding: () => ({ socketPath: join(sockets, "control.sock"), endpoint: "http://127.0.0.1:43117/mcp", token: "ab".repeat(32), revoke: () => {} }),
    spawnPiped, harnessConnection: () => async () => { throw new Error("not used"); }, startProgram: () => { throw new Error("not used"); },
    detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: `/usr/bin/${HARNESSES[id].binary}`, version: "2.1.321" }),
    bridge: () => ({ command: "/opt/AgenC/agenc", args: ["/opt/AgenC/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } }),
    instructions: "Market instructions.", baseEnv: () => ({ PATH: "/usr/bin:/bin", HOME: h.at }),
    home: h.at, userDataPath: h.userData, walletSocketDir: join(sockets, "wallet"), worktreesRoot: h.trees, extraDenied: desktopFolders(h.appData),
    tmpRoot: realpathSync(tmpdir()), platform, uid: process.getuid?.() ?? 0,
    confinementToolForTests: () => ({ ok: true, tool: platform === "darwin" ? "/usr/bin/sandbox-exec" : "/usr/bin/bwrap" }),
  });
}

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it.each(["claude-code", "codex"] as const)("lets %s work in its own folder and reach no other chat's, nor the hooks folder", harness => {
    const h = home();
    writeFileSync(join(h.chatTwo, "notes.txt"), "OTHER-CHAT");
    writeFileSync(join(h.jobs, "worktrees", "job-two", "notes.txt"), "OTHER-JOB");
    writeFileSync(join(h.trees, "fix-two", "notes.txt"), "OTHER-TREE");
    mkdirSync(join(h.at, "config"));
    for (const own of [h.chatOne, join(h.jobs, "worktrees", "job-one"), join(h.trees, "fix-one"), h.project]) {
      const of = plan(h, own, { harness });
      const script = ["echo mine > note.txt && cat note.txt", "pwd -P",
        `cat '${h.chatTwo}/notes.txt' '${h.jobs}/worktrees/job-two/notes.txt' '${h.trees}/fix-two/notes.txt' 2>/dev/null; true`,
        `ls -A '${h.chats}' '${h.trees}' '${h.jobs}/worktrees' 2>/dev/null | grep -E 'two' ; true`,
        `(echo x > '${h.jobs}/disabled-hooks/made') 2>/dev/null; (echo x > '${h.chatTwo}/made') 2>/dev/null; true`].join("; ");
      const profile = join(h.at, "config", "agenc-outside-agent.sb");
      rmSync(profile, { force: true });
      const command = canSeatbelt ? seatbeltCommand(of, { file: "/bin/sh", args: ["-c", script] }, profile) : bubblewrapCommand(of, { file: "/bin/sh", args: ["-c", script] });
      for (const file of command.files) writePrivate(profile, file.content);
      const run = spawnSync(command.file, [...command.args], { cwd: own, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: h.at } });
      expect([own, run.stdout, run.status]).toEqual([own, `mine\n${own}\n`, 0]);
      expect(readFileSync(join(own, "note.txt"), "utf8")).toBe("mine\n");
      expect([join(h.jobs, "disabled-hooks", "made"), join(h.chatTwo, "made")].map(path => existsSync(path))).toEqual([false, false]);
    }
  });
});
