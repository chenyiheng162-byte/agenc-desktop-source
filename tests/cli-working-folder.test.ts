import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({ app: { getPath: () => mocks.userData, getVersion: () => "fixture", isPackaged: false }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
import { resolveAgencCliCwd, runCommand } from "../src/main/daemon/cli.js";

/** Folders by owner and mode, as Linux and macOS lay them out. */
const FOLDERS: Record<string, [uid: number, mode: number]> = {
  "/": [0, 0o40755],
  "/tmp": [0, 0o41777],
  "/tmp/mine": [1000, 0o40700],
  "/run": [0, 0o40755],
  "/run/user": [0, 0o40755],
  "/run/user/1000": [1000, 0o40700],
  "/run/user/1001": [1001, 0o40700],
  "/var": [0, 0o40755],
  "/var/folders": [0, 0o40755],
  "/var/folders/ab": [0, 0o40755],
  "/var/folders/ab/cd": [1000, 0o40755],
  "/var/folders/ab/cd/T": [1000, 0o40700],
};
const computer = (temp: string, uid: number | undefined = 1000) => ({ uid, temp, stat: (path: string) => {
  const folder = FOLDERS[path];
  if (folder === undefined) throw new Error("ENOENT");
  return { uid: folder[0], mode: folder[1] };
} });

beforeEach(() => { mocks.userData = join(realpathSync(mkdtempSync(join(tmpdir(), "cli-folder-"))), "AgenC"); });
afterEach(() => { rmSync(join(mocks.userData, ".."), { recursive: true, force: true }); });

describe("the folder Core's command line starts in", () => {
  it("is the person's own: their temporary folder on macOS, their runtime folder on Linux", () => {
    expect(resolveAgencCliCwd({}, computer("/var/folders/ab/cd/T"))).toBe("/var/folders/ab/cd/T");
    expect(resolveAgencCliCwd({ XDG_RUNTIME_DIR: "/run/user/1000" }, computer("/tmp"))).toBe("/run/user/1000");
  });

  it("is a folder of the app's where neither is only theirs", () => {
    const own = join(mocks.userData, "command-line");
    for (const [env, temp] of [
      [{}, "/tmp"],
      // A folder of their own inside one that everyone can write.
      [{}, "/tmp/mine"],
      [{ XDG_RUNTIME_DIR: "/run/user/1001" }, "/tmp"],
      [{ XDG_RUNTIME_DIR: "/run/user/4000" }, "/tmp"],
    ] as const) expect(resolveAgencCliCwd(env, computer(temp))).toBe(own);
    expect(statSync(own).mode & 0o777).toBe(0o700);
  });

  it("stays what AGENC_WORKSPACE names, and the temporary folder on Windows", () => {
    expect(resolveAgencCliCwd({ AGENC_WORKSPACE: "/srv/project" }, computer("/tmp"))).toBe("/srv/project");
    expect(resolveAgencCliCwd({}, { ...computer("/tmp"), uid: undefined })).toBe("/tmp");
    expect(existsSync(mocks.userData)).toBe(false);
  });

  it("is where a command runs", async () => {
    const shown = await runCommand(process.execPath, ["-e", "process.stdout.write(process.cwd())"], {}, undefined, { timeoutMs: 5000 });
    expect(shown).toBe(realpathSync(resolveAgencCliCwd({})));
    const { mode } = statSync(shown);
    expect(mode & 0o022).toBe(0);
  });
});
