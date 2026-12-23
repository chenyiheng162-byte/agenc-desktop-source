/** A skill's page reads its SKILL.md: a regular file, bounded, whatever the skill's folder holds under that name. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));
import { skillMarkdown } from "../src/main/daemon/plugins.js";

let root: string;
const skill = (name: string): string => { mkdirSync(join(root, name)); return join(root, name); };
const read = (...paths: string[]) => skillMarkdown({ skillPaths: new Set(paths) } as never, paths[0]!);
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-skill-"))); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it("reads a skill, also one in a linked folder, up to its limit", async () => {
  writeFileSync(join(skill("one"), "SKILL.md"), "# One\n");
  await expect(read(join(root, "one"))).resolves.toBe("# One\n");
  symlinkSync(join(root, "one"), join(root, "linked"));
  await expect(read(join(root, "linked"))).resolves.toBe("# One\n");
  writeFileSync(join(skill("long"), "SKILL.md"), "x".repeat(3 * 1024 * 1024));
  await expect(read(join(root, "long"))).resolves.toHaveLength(128 * 1024);
});

it.skipIf(process.platform === "win32")("does not read what a link or a pipe puts in its place", async () => {
  writeFileSync(join(root, "notes.txt"), "invented words");
  symlinkSync(join(root, "notes.txt"), join(skill("linked"), "SKILL.md"));
  symlinkSync("/dev/zero", join(skill("endless"), "SKILL.md"));
  execFileSync("mkfifo", [join(skill("pipe"), "SKILL.md")]);
  for (const name of ["linked", "endless", "pipe"]) await expect(read(join(root, name)), name).rejects.toThrow("cannot be read");
  await expect(skillMarkdown({ skillPaths: new Set() } as never, join(root, "linked"))).rejects.toThrow("unknown skill path");
});
