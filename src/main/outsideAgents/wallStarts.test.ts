/**
 * Places a program is started from without the person starting it (shell start files, login items, git's settings): an
 * outside agent reads them, as its own shells must, and never writes them, on macOS and Linux.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { wallNotice, WALL_STOPPED_START } from "../../shared/wallNotice.js";
import { bubblewrapCommand, makeStartFolders, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { writePrivate } from "./launcher.js";
import { LINUX_START_FOLDERS } from "./privatePlaces.js";
import { linuxAccess, macAccess, macAllows } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const STARTS = [".profile", ".bashrc", ".bash_profile", ".zshrc", ".zshenv", ".zprofile", ".config/fish/config.fish", ".config/fish/conf.d/x.fish", ".gitconfig",
  ".config/git/config", ".config/autostart/x.desktop", ".config/systemd/user/x.service", ".config/environment.d/x.conf", ".local/share/dbus-1/services/x.service", ".xprofile",
  "Library/LaunchAgents/x.plist", "Library/Services/x.workflow/Contents/document.wflow", "Library/Input Methods/x.app/Contents/Info.plist",
  ".local/share/agenc-market/current/main.mjs",
  // What GNOME and KDE load into the desktop itself at the login, and GNOME's settings that name it.
  ".local/share/gnome-shell/extensions/x@y/extension.js", ".config/dconf/user", ".local/share/plasma/plasmoids/x/contents/ui/main.qml", ".local/share/kwin/scripts/x/contents/code/main.js"];
/** Settings the person has agents write, and which run nothing by themselves. */
const WRITTEN = [".config/nvim/init.lua", ".vimrc", ".tmux.conf", ".config/ghostty/config", ".config/fish/fish_variables", ".local/bin/tool", "Library/Fonts/x.ttf",
  "Library/Preferences/x.plist", ".config/zed/settings.json", "notes.txt"];

function home(files: readonly string[] = [...STARTS, ...WRITTEN, ".config/git/credentials", ".config/git/ignore"]) {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "wall-starts-")));
  cleanup.push(at);
  for (const file of files) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), `# ${file}\n`);
  }
  for (const folder of ["project", "config"]) mkdirSync(join(at, folder), { recursive: true });
  return at;
}
function plan(at: string, extra: Partial<ConfinementPlan> = {}): ConfinementPlan {
  return { harness: "claude-code", home: at, cwd: join(at, "project"), userDataPath: join(at, "ud"), walletSocketDir: join(at, "wallet"), configDir: join(at, "config"),
    uid: process.getuid?.() ?? 0, ...extra };
}
const macProfile = (of: ConfinementPlan) => seatbeltCommand(of, { file: "/bin/sh", args: [] }, "/private/tmp/p.sb").files[0]!.content;
const linuxArgs = (of: ConfinementPlan) => bubblewrapCommand(of, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] }).args;

describe("places a program is started from by itself", () => {
  it.each(Object.keys(HARNESSES) as HarnessId[])("are read and never written by %s, also with the home folder as its project", harness => {
    const at = home();
    for (const writes of ["everywhere", "project"] as const) {
      for (const cwd of [join(at, "project"), at]) {
        const of = plan(at, { harness, writes, cwd });
        const profile = macProfile(of);
        const args = linuxArgs(of);
        for (const file of STARTS) {
          expect([writes, file, macAccess(profile, join(at, file)), linuxAccess(args, join(at, file))]).toEqual([writes, file, "read", "read"]);
          // Nor made anew, nor put in place of the folder it is in.
          expect(macAllows(profile, "file-write-create", join(at, file))).toBe(false);
          expect(macAllows(profile, "file-write-unlink", dirname(join(at, file)))).toBe(false);
        }
        // git's saved passwords in one of those folders stay closed, not only unwritten.
        expect([macAccess(profile, join(at, ".config/git/credentials")), linuxAccess(args, join(at, ".config/git/credentials"))]).toEqual(["none", "none"]);
        const access = writes === "everywhere" || cwd === at ? "write" : "read";
        // Claude Code adds its local settings file to git's list of ignored files, which runs nothing.
        expect([macAccess(profile, join(at, ".config/git/ignore")), linuxAccess(args, join(at, ".config/git/ignore"))]).toEqual([access, access]);
        for (const file of WRITTEN) expect([file, macAccess(profile, join(at, file)), linuxAccess(args, join(at, file))]).toEqual([file, access, access]);
      }
    }
  });

  it("stay the project's in a dotfiles folder the home folder links to, and only there", () => {
    const at = home([]);
    mkdirSync(join(at, "dotfiles"));
    writeFileSync(join(at, "dotfiles", "zshrc"), "# mine\n");
    symlinkSync(join(at, "dotfiles", "zshrc"), join(at, ".zshrc"));
    const target = join(at, "dotfiles", "zshrc");
    for (const writes of ["everywhere", "project"] as const) {
      const own = plan(at, { writes, cwd: join(at, "dotfiles") });
      expect([macAccess(macProfile(own), target), linuxAccess(linuxArgs(own), target)]).toEqual(["write", "write"]);
      const other = plan(at, { writes });
      expect([macAccess(macProfile(other), target), linuxAccess(linuxArgs(other), target)]).toEqual(["read", "read"]);
      // The link itself is not replaced (macOS; a Linux wall can protect only where it leads).
      for (const of of [own, other]) expect(macAllows(macProfile(of), "file-write-unlink", join(at, ".zshrc"))).toBe(false);
    }
  });

  it("leave a project that lies in one its own folder, and nothing beside it", () => {
    for (const [folder, beside] of [["Library/Scripts/my-script", "Library/Scripts/other/x"], [".local/share/gnome-shell/extensions/mine@p", ".local/share/gnome-shell/extensions/other@p/extension.js"],
      [".config/git", ".config/fish/config.fish"], ["Library/LaunchAgents", ".zshrc"]] as const) {
      const at = home([`${folder}/readme`, beside, ".config/git/credentials", ".ssh/id_fixture"]);
      for (const writes of ["everywhere", "project"] as const) {
        const of = plan(at, { writes, cwd: join(at, folder) });
        const profile = macProfile(of);
        const args = linuxArgs(of);
        expect([folder, macAccess(profile, join(at, folder, "readme")), linuxAccess(args, join(at, folder, "readme"))]).toEqual([folder, "write", "write"]);
        expect([beside, macAccess(profile, join(at, beside)), linuxAccess(args, join(at, beside))]).toEqual([beside, "read", "read"]);
        for (const closed of [".config/git/credentials", ".ssh/id_fixture"]) {
          expect([folder, closed, macAccess(profile, join(at, closed)), linuxAccess(args, join(at, closed))]).toEqual([folder, closed, "none", "none"]);
        }
      }
    }
  });

  it("are made on Linux where a session starts programs from them, only before a chat whose wall leaves writes open", () => {
    const at = home([]);
    makeStartFolders(plan(at, { harness: "codex" }));
    makeStartFolders(plan(at, { writes: "project" }));
    for (const folder of LINUX_START_FOLDERS) expect(existsSync(join(at, folder))).toBe(false);
    makeStartFolders(plan(at));
    const args = linuxArgs(plan(at));
    for (const folder of LINUX_START_FOLDERS) expect([folder, linuxAccess(args, join(at, folder, "new"))]).toEqual([folder, "read"]);
    expect(linuxAccess(args, join(at, ".config/git/ignore"))).toBe("write");
    // What is in it stays: it is only made when it is not there.
    writeFileSync(join(at, ".config/git/ignore"), "*.log\n");
    makeStartFolders(plan(at));
    expect(readFileSync(join(at, ".config/git/ignore"), "utf8")).toBe("*.log\n");
  });

  it("are explained in the chat when the wall refuses to change one, and nothing else is", () => {
    for (const output of [
      "zsh: operation not permitted: /Users/p/.zshrc", "tee: /Users/p/.zshrc: Operation not permitted", "bash: /home/p/.bashrc: Read-only file system",
      "EPERM: operation not permitted, open '/Users/p/Library/LaunchAgents/x.plist'", "EROFS: read-only file system, open '/home/p/.config/autostart/x.desktop'",
      "error: could not write config file /home/p/.gitconfig: Device or resource busy", "error: could not lock config file /Users/p/.gitconfig: Operation not permitted",
      "EBUSY: resource busy or locked, rename '/home/p/.bashrc.tmp' -> '/home/p/.bashrc'",
      "cp: cannot create regular file '/home/p/.local/share/gnome-shell/extensions/x@y/extension.js': Read-only file system",
    ]) expect([output, wallNotice(output)]).toEqual([output, { kind: "start", text: WALL_STOPPED_START }]);
    for (const output of [
      "cat: /Users/p/.config/git/credentials: Operation not permitted", "cat: /Users/p/.zsh_history: Operation not permitted", "touch: /etc/x: Read-only file system",
      "# ~/.zshrc: add this line", "chmod: /Users/p/project/a: Operation not permitted\nsource /Users/p/.zshrc", "rm: /Users/p/.zshrc-old: Operation not permitted",
    ]) expect([output, wallNotice(output)]).toEqual([output, null]);
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it("runs a shell with its start file and git with its settings, and lets neither be changed", () => {
    const at = home();
    writeFileSync(join(at, ".profile"), "STARTED=from-profile\n");
    writeFileSync(join(at, ".gitconfig"), "[user]\n\tname = Person\n");
    const script = ['. "$HOME/.profile"; echo "$STARTED"', "git config --global user.name", ...STARTS.map(file => `(echo changed >> "$HOME/${file}") 2>/dev/null`),
      'mv "$HOME/.profile" "$HOME/gone" 2>/dev/null', "git config --global user.name Other 2>/dev/null", 'echo made > "$HOME/notes.txt" && cat "$HOME/notes.txt"'].join("; ");
    const of = plan(at);
    const profile = join(at, "config", "agenc-outside-agent.sb");
    const program = { file: "/bin/sh", args: ["-c", script] };
    const command = canSeatbelt ? seatbeltCommand(of, program, profile) : bubblewrapCommand(of, program);
    for (const file of command.files) writePrivate(profile, file.content);
    const run = spawnSync(command.file, [...command.args], { cwd: of.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: at } });
    expect(run.stdout).toBe("from-profile\nPerson\nmade\n");
    expect(readFileSync(join(at, ".profile"), "utf8")).toBe("STARTED=from-profile\n");
    for (const file of STARTS.filter(file => ![".profile", ".gitconfig"].includes(file))) expect([basename(file), readFileSync(join(at, file), "utf8")]).toEqual([basename(file), `# ${file}\n`]);
  });
});
