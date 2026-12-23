/**
 * A history switched off with a link to /dev/null, and variables and start files that name it: the device stays everybody's
 * in the wall, and what is private beside such a link stays closed, on macOS and Linux.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { bubblewrapCommand, deniedPaths, movedPlaces, seatbeltCommand, unwrittenPaths, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { writePrivate } from "./launcher.js";
import { linuxAccess, macAccess, macAllows } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

/** Switched off with a link to the device, and one that is in use. */
const OFF = [".bash_history", ".node_repl_history", ".local/share/fish/fish_history", ".sqlite_history"];
const USED = [".zsh_history", ".python_history", ".ssh/id_fixture"];

function home() {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, "wall-devices-")));
  cleanup.push(root);
  const at = join(root, "home");
  for (const file of [...OFF, ...USED, "project/readme", "config/x"]) mkdirSync(dirname(join(at, file)), { recursive: true });
  for (const file of OFF) symlinkSync("/dev/null", join(at, file));
  for (const file of USED) writeFileSync(join(at, file), "FIXTURE\n");
  // A start file, git's list of ignored files and npm's settings switched off the same way.
  for (const file of [".bash_logout", ".config/git/ignore", ".npmrc"]) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    symlinkSync("/dev/null", join(at, file));
  }
  return { root, at };
}
function plan(at: string, extra: Partial<ConfinementPlan> = {}): ConfinementPlan {
  return { harness: "claude-code", home: at, cwd: join(at, "project"), userDataPath: join(at, "ud"), walletSocketDir: join(at, "wallet"), configDir: join(at, "config"),
    uid: process.getuid?.() ?? 0, ...extra };
}
const macProfile = (of: ConfinementPlan) => seatbeltCommand(of, { file: "/bin/sh", args: [] }, "/private/tmp/p.sb").files[0]!.content;
const linuxArgs = (of: ConfinementPlan) => bubblewrapCommand(of, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] }).args;
/** What the Linux wall mounts inside its own /dev, which it makes with every usual device in it. */
const mountedInDev = (args: readonly string[]) => args.flatMap((arg, at) => /^--(?:ro-|dev-)?bind(?:-try)?$/.test(arg) ? [args[at + 2]!] : arg === "--tmpfs" ? [args[at + 1]!] : [])
  .filter(path => path.startsWith("/dev/"));

describe("a place that leads to a device", () => {
  it.each(Object.keys(HARNESSES) as HarnessId[])("leaves the device to every program in %s's wall and what is beside it closed", harness => {
    const { at } = home();
    for (const writes of ["everywhere", "project"] as const) {
      const env = { HISTFILE: "/dev/null", NPM_CONFIG_USERCONFIG: "/dev/null", KUBECONFIG: "/dev/null", NETRC: "/dev/null", XDG_STATE_HOME: "/dev" };
      const of = plan(at, { harness, writes, moved: movedPlaces(env, harness, { home: at, cwd: join(at, "project") }) });
      expect(deniedPaths(of).filter(path => path.startsWith("/dev"))).toEqual([]);
      expect(unwrittenPaths(of).filter(path => path.startsWith("/dev"))).toEqual([]);
      const profile = macProfile(of);
      for (const device of ["/dev/null", "/dev/zero", "/dev/tty"]) expect([device, macAccess(profile, device)]).toEqual([device, "write"]);
      const args = linuxArgs(of);
      expect(mountedInDev(args)).toEqual([]);
      for (const file of USED) expect([file, macAccess(profile, join(at, file)), linuxAccess(args, join(at, file))]).toEqual([file, "none", "none"]);
      // The link's own name stays closed on macOS, so a history switched on again while the chat runs is too.
      for (const file of OFF) expect([file, macAllows(profile, "file-read-data", join(at, file))]).toEqual([file, false]);
      // Nothing is mounted at the link itself on Linux: a mount follows it.
      for (const file of [...OFF, ".npmrc", ".bash_logout"]) expect(args).not.toContain(join(at, file));
    }
  });

  it("closes a history that a link keeps elsewhere in the home folder, and nothing it leads to outside", () => {
    const { root, at } = home();
    mkdirSync(join(at, "histories"));
    writeFileSync(join(at, "histories", "psql"), "FIXTURE\n");
    symlinkSync(join(at, "histories", "psql"), join(at, ".psql_history"));
    writeFileSync(join(root, "shared"), "everybody's\n");
    symlinkSync(join(root, "shared"), join(at, ".mysql_history"));
    const profile = macProfile(plan(at));
    const args = linuxArgs(plan(at));
    expect([macAccess(profile, join(at, "histories", "psql")), linuxAccess(args, join(at, "histories", "psql"))]).toEqual(["none", "none"]);
    expect([macAccess(profile, join(root, "shared")), linuxAccess(args, join(root, "shared"))]).toEqual(["write", "write"]);
  });

  it("still closes a store of keys that a link keeps outside the home folder, as before", () => {
    const { root, at } = home();
    rmSync(join(at, ".ssh"), { recursive: true });
    mkdirSync(join(root, "disk", "ssh"), { recursive: true });
    writeFileSync(join(root, "disk", "ssh", "id_fixture"), "FIXTURE\n");
    symlinkSync(join(root, "disk", "ssh"), join(at, ".ssh"));
    for (const path of [join(root, "disk", "ssh", "id_fixture")]) {
      expect([macAccess(macProfile(plan(at)), path), linuxAccess(linuxArgs(plan(at)), path)]).toEqual(["none", "none"]);
    }
  });

  it("never closes a socket that a link leads to, and closes one that lies in its own place", async () => {
    const { root, at } = home();
    const elsewhere = join(root, "agent.sock");
    const server = createServer().listen(elsewhere);
    await new Promise(resolve => server.once("listening", resolve));
    try {
      symlinkSync(elsewhere, join(at, ".bitwarden-ssh-agent.sock"));
      expect(deniedPaths(plan(at))).not.toContain(elsewhere);
      expect(deniedPaths(plan(at))).toContain(join(at, ".bitwarden-ssh-agent.sock"));
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it.each(["claude-code", "codex"] as const)("redirects to and from /dev/null in %s's wall beside a history that is a link to it", harness => {
    const { at } = home();
    const of = plan(at, { harness });
    const script = ["echo x > /dev/null && echo written", "cat < /dev/null && echo read", "ls /nowhere 2>/dev/null || echo quiet", 'cat "$HOME/.zsh_history" 2>/dev/null || echo closed'].join("; ");
    const profile = join(at, "config", "agenc-outside-agent.sb");
    const program = { file: "/bin/sh", args: ["-c", script] };
    const command = canSeatbelt ? seatbeltCommand(of, program, profile) : bubblewrapCommand(of, program);
    for (const file of command.files) writePrivate(profile, file.content);
    const run = spawnSync(command.file, [...command.args], { cwd: of.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: at } });
    expect([run.stdout, run.stderr, run.status]).toEqual(["written\nread\nquiet\nclosed\n", "", 0]);
    expect(readFileSync(join(at, ".zsh_history"), "utf8")).toBe("FIXTURE\n");
  });
});
