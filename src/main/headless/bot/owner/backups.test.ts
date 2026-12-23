/** Backup files on this computer, and their second copy where Grok keeps files over a new computer. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyOf, keepCopy } from "./backups.js";

describe("the second copy of a backup", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("lies where Grok keeps files, the newest three of each wallet, and is left out where there is no such folder", () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-copy-"));
    const workspace = join(folder, "workspace");
    vi.stubEnv("AGENC_MARKET_WORKSPACE", workspace);
    let createdAt = 0;
    const made = (mark: string, main = "mine"): string => {
      const file = join(folder, `AgenC-${mark}-backup-2026-12-22.agencbackup`);
      writeFileSync(file, `{"format":"agenc-wallet-backup","createdAt":${createdAt += 1},"network":"mainnet","main":"${main}","agents":1}`);
      keepCopy(file);
      return file;
    };
    try {
      expect(copyOf(made("AAAA"))).toBeNull();
      expect(existsSync(workspace)).toBe(false);
      mkdirSync(workspace);
      made("BBBB", "another wallet");
      for (const mark of ["CCCC", "DDDD", "EEEE", "FFFF"]) made(mark);
      writeFileSync(join(workspace, "AgenC", "a file of the person.txt"), "mine");
      const last = made("GGGG");
      const there = join(workspace, "AgenC");
      expect(readdirSync(there).sort()).toEqual([...["BBBB", "EEEE", "FFFF", "GGGG"].map((mark) => `AgenC-${mark}-backup-2026-12-22.agencbackup`), "a file of the person.txt"]);
      expect(copyOf(last)).toBe(there);
      expect(readFileSync(join(there, basename(last)))).toEqual(readFileSync(last));
      expect([statSync(there).mode & 0o777, statSync(join(there, basename(last))).mode & 0o777]).toEqual([0o700, 0o600]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
