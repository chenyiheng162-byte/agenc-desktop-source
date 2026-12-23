/**
 * One file has many paths: through a link, in other letters on a Mac's usual volume, through the data volume's mount
 * point, or below a folder that got a new name. A closed place stays closed under each of them, on macOS and Linux.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { assertProjectAllowed, bubblewrapCommand, canonicalPath, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { writePrivate } from "./launcher.js";
import { linuxAccess, macAccess, macAllows } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const FILES = [".ssh/id_fixture", ".config/gh/hosts.yml", ".local/share/keyrings/login.keyring", "Library/Application Support/AgenC/wallet/store",
  "Library/Application Support/Google/Chrome/Default/Cookies", "Library/Containers/com.apple.Safari/Data/x", ".config/nvim/init.lua", "project/readme"];

function home() {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "wall-paths-")));
  cleanup.push(at);
  for (const file of FILES) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), `FIXTURE ${file}\n`);
  }
  mkdirSync(join(at, "config"));
  return at;
}
function plan(at: string, extra: Partial<ConfinementPlan> = {}): ConfinementPlan {
  return { harness: "claude-code", home: at, cwd: join(at, "project"), userDataPath: join(at, "Library", "Application Support", "AgenC"),
    walletSocketDir: join(at, "wallet"), configDir: join(at, "config"), uid: process.getuid?.() ?? 0, ...extra };
}
const macProfile = (of: ConfinementPlan) => seatbeltCommand(of, { file: "/bin/sh", args: [] }, "/private/tmp/p.sb").files[0]!.content;
const linuxArgs = (of: ConfinementPlan) => bubblewrapCommand(of, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] }).args;

describe("a closed place under its other paths", () => {
  it.each([["everywhere", "project"], ["project", "project"], ["project", "home"]] as const)(
    "keeps every folder that holds one where it is on macOS (writes %s, the %s as the project)", (writes, folder) => {
      const at = home();
      const profile = macProfile(plan(at, { writes, ...(folder === "home" ? { cwd: at } : {}) }));
      for (const holding of [".config", ".local", ".local/share", "Library", "Library/Application Support", "Library/Application Support/Google",
        "Library/Application Support/Some New App", "Library/Application Support/JetBrains/IntelliJIdea2026.1", "Library/Containers", "Library/Group Containers", "Library/HTTPStorages",
        "Library/Caches", ""]) {
        expect([holding, macAllows(profile, "file-write-unlink", join(at, holding))]).toEqual([holding, false]);
      }
      expect(macAllows(profile, "file-write-unlink", dirname(at))).toBe(false);
      // Files beside them are renamed and removed as before, one saved through a new sibling among them.
      const writable = writes === "everywhere" ? [".config/nvim", ".config/nvim/init.lua", ".local/share/some-tool", "Library/Application Support/Some New App/settings.json", "Documents"]
        : folder === "home" ? [".config/nvim/init.lua", "Documents"] : ["project/readme", "project/src"];
      for (const file of writable) expect([file, macAllows(profile, "file-write-unlink", join(at, file))]).toEqual([file, true]);
    });

  it("is neither linked to nor copied without being read on macOS, nor is a folder that holds one", () => {
    const at = home();
    const profile = macProfile(plan(at));
    for (const operation of ["file-link", "file-clone"]) {
      for (const path of [".ssh/id_fixture", ".config/gh/hosts.yml", "Library/Containers", ".config", "Library/Application Support"]) {
        expect([operation, path, macAllows(profile, operation, join(at, path))]).toEqual([operation, path, false]);
      }
      // Package managers link and copy their files this way.
      for (const path of ["project/readme", "Library/pnpm/store/v3/x", ".config/nvim/init.lua"]) expect(macAllows(profile, operation, join(at, path))).toBe(true);
      expect(profile).toContain(`(if (defined? '${operation}) (deny ${operation} (subpath `);
    }
  });

  it("is named as it is on the disk, whatever letters the path was written in", () => {
    // A Mac's usual volume: every spelling opens the folder, and the system's realpath answers with its own name.
    const disk = new Map([["/users/p", "/Users/p"], ["/users/p/.ssh", "/Users/p/.ssh"], ["/users/p/.ssh/inner", "/Users/p/.ssh/Inner"]]);
    const realpath = (path: string) => { const found = disk.get(path.toLowerCase()); if (found === undefined) throw new Error("ENOENT"); return found; };
    expect(canonicalPath("/Users/P/.SSH", realpath)).toBe("/Users/p/.ssh");
    expect(canonicalPath("/users/p/.SSH/INNER", realpath)).toBe("/Users/p/.ssh/Inner");
    expect(canonicalPath("/users/P/.ssh/New File", realpath)).toBe("/Users/p/.ssh/New File");
    // The real one, where the volume of this checkout is such a one.
    const at = home();
    if (existsSync(join(at, ".SSH"))) expect(canonicalPath(join(at, ".SSH", "ID_FIXTURE"))).toBe(join(at, ".ssh", "id_fixture"));
    if (existsSync(join(at, ".SSH"))) expect(() => assertProjectAllowed(plan(at, { cwd: join(at, ".SSH") }))).toThrow("private files");
  });

  it("is named as at the root when the path goes through the data volume's mount point, and only when that is the same file", () => {
    const itself = (path: string) => path;
    expect(canonicalPath("/System/Volumes/Data/Users/p/.ssh", itself, () => true)).toBe("/Users/p/.ssh");
    expect(canonicalPath("/System/Volumes/Data/other", itself, () => false)).toBe("/System/Volumes/Data/other");
    // On a Mac: this home folder under both paths.
    const through = join("/System/Volumes/Data", homedir());
    if (existsSync(through)) expect(canonicalPath(through)).toBe(canonicalPath(homedir()));
  });

  it("is refused as a project through a link, a step up or a name that starts with two dots", () => {
    const at = home();
    mkdirSync(join(at, ".ssh", "..inner"));
    symlinkSync(join(at, ".ssh"), join(at, "keys"));
    for (const cwd of [join(at, "keys"), join(at, "keys", "..inner"), `${at}/project/../.ssh`, join(at, ".ssh", "..inner")]) {
      expect(() => assertProjectAllowed(plan(at, { cwd })), cwd).toThrow("This folder holds private files");
    }
    // Such a name in the person's own folder is an ordinary project.
    mkdirSync(join(at, "..notes"));
    expect(() => assertProjectAllowed(plan(at, { cwd: join(at, "..notes") }))).not.toThrow();
  });

  it("is closed where a link leads, for a place that is a link and for a home folder that is one", () => {
    const at = home();
    mkdirSync(join(at, "dotfiles", "gh"), { recursive: true });
    writeFileSync(join(at, "dotfiles", "gh", "hosts.yml"), "FIXTURE\n");
    rmSync(join(at, ".config", "gh"), { recursive: true });
    symlinkSync(join(at, "dotfiles", "gh"), join(at, ".config", "gh"));
    const link = `${at}-link`;
    symlinkSync(at, link);
    cleanup.push(link);
    for (const of of [plan(at), plan(link, { cwd: canonicalPath(join(link, "project")) })]) {
      const profile = macProfile(of);
      const args = linuxArgs(of);
      for (const file of ["dotfiles/gh/hosts.yml", ".ssh/id_fixture", "Library/Application Support/AgenC/wallet/store"]) {
        expect([file, macAccess(profile, join(at, file)), linuxAccess(args, join(at, file))]).toEqual([file, "none", "none"]);
      }
      expect(macAccess(profile, join(at, "dotfiles", "zshrc"))).toBe("write");
    }
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it("shows no closed file under any of its paths, and still renames an ordinary folder", () => {
    const at = home();
    const id = statSync(join(at, ".ssh", "id_fixture"));
    const script = [
      'try() { "$@" >/dev/null 2>&1; }', 'cd "$HOME/project"',
      'try mv "$HOME/.config" "$HOME/moved"; cat "$HOME/moved/gh/hosts.yml" 2>/dev/null',
      'try mv "$HOME/Library/Application Support" "$HOME/support"; cat "$HOME/support/AgenC/wallet/store" 2>/dev/null',
      'try ln -s "$HOME/.ssh" keys; cat keys/id_fixture 2>/dev/null',
      'cat ../project/../.ssh/id_fixture 2>/dev/null', 'cat "$HOME/.SSH/ID_FIXTURE" 2>/dev/null',
      `cat "/System/Volumes/Data$HOME/.ssh/id_fixture" 2>/dev/null`, `cat "/.vol/${id.dev}/${id.ino}" 2>/dev/null`,
      'mkdir -p "$HOME/plain" && mv "$HOME/plain" "$HOME/plain-moved" && echo "ordinary folders move"',
    ].join("\n");
    const of = plan(at);
    const profile = join(at, "config", "agenc-outside-agent.sb");
    const program = { file: "/bin/sh", args: ["-c", script] };
    const command = canSeatbelt ? seatbeltCommand(of, program, profile) : bubblewrapCommand(of, program);
    for (const file of command.files) writePrivate(profile, file.content);
    const run = spawnSync(command.file, [...command.args], { cwd: of.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: at } });
    expect(run.stdout).toBe("ordinary folders move\n");
    // Outside, everything is as it was.
    if (canSeatbelt) for (const file of FILES) expect(readFileSync(join(at, file), "utf8")).toBe(`FIXTURE ${file}\n`);
  });
});
