import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { botPaths, prepareFolders } from "../paths.js";
import { ensureBackground, startBackground } from "./ensure.js";

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-ensure-"))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it("starts the version in use through the installed command, not the folder an old connector runs from", async () => {
  const said = join(root, "said");
  const command = join(root, "agenc-market");
  writeFileSync(command, `#!/bin/sh\necho "$AGENC_MARKET_HOME $*" > '${said}'\n`, { mode: 0o755 });
  vi.stubEnv("AGENC_MARKET_COMMAND", command);
  const paths = botPaths(join(root, "home"));
  startBackground(paths);
  for (let i = 0; i < 100 && !(existsSync(said) && readFileSync(said, "utf8").endsWith("\n")); i += 1) await pause(20);
  expect(readFileSync(said, "utf8")).toBe(`${paths.home} run\n`);
});

it("says why AgenC cannot start instead of asking everybody to try again for ever", async () => {
  const command = join(root, "agenc-market");
  writeFileSync(command, "#!/bin/sh\necho 'AgenC stopped: /home/state/events.jsonl is damaged.' >&2\nexit 1\n", { mode: 0o755 });
  vi.stubEnv("AGENC_MARKET_COMMAND", command);
  const paths = botPaths(join(root, "home")), begun = performance.now();
  prepareFolders(paths);
  writeFileSync(paths.config, "{}", { mode: 0o600 });
  await expect(ensureBackground(paths, "connector")).rejects.toMatchObject({ error: "failed", again: "later",
    message: "AgenC cannot start now. AgenC stopped: /home/state/events.jsonl is damaged." });
  expect(performance.now() - begun).toBeLessThan(5_000);
});

it.each([
  ["names a disk that was full", "echo 'AgenC stopped: ENOSPC: no space left on device, write' >&2; exit 1", "This computer has no space left, so AgenC cannot save what it does. When there is room again, ask for market_status before anything else."],
  ["names a disk that took not even the reason", "exit 74", "This computer has no space left, so AgenC cannot save what it does. When there is room again, ask for market_status before anything else."],
  ["names files that are closed to it", "echo 'AgenC stopped: unable to open database file' >&2; exit 1", "This computer does not let AgenC save its files in ~/.agenc-market. When it does again, ask for market_status before anything else."],
  ["takes no line of its log and no word of an earlier start for the reason", "echo '2026-12-22T10:00:01.000Z the wallet service ended (SIGKILL)' >&2; exit 1", "AgenC cannot start now. Try again in a minute."],
])("%s", async (_what, ends, message) => {
  const command = join(root, "agenc-market"), paths = botPaths(join(root, "home"));
  writeFileSync(command, `#!/bin/sh\n${ends}\n`, { mode: 0o755 });
  vi.stubEnv("AGENC_MARKET_COMMAND", command);
  prepareFolders(paths);
  writeFileSync(paths.log, "AgenC stopped: /home/state/events.jsonl is damaged.\n2026-12-22T10:00:00.000Z chat: grok, cards: null\n", { mode: 0o600 });
  await expect(ensureBackground(paths, "connector", { setup: true })).rejects.toMatchObject({ error: "failed", again: "later", message });
});

it("tells a chat that is still open that AgenC was removed", async () => {
  vi.stubEnv("AGENC_MARKET_COMMAND", join(root, "current/agenc-market"));
  await expect(ensureBackground(botPaths(join(root, "home")), "owner", { setup: true })).rejects.toThrow("AgenC was removed from this computer.");
});
