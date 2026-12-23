import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { botPaths } from "../paths.js";
import { hand, lettingIn } from "./hand.js";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "bot-hand-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));
const put = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
const claim = (openClaim: unknown) => put(join(botPaths(home).wallet, "mainnet", "earn", "agent-1", "state.json"), { openClaim });

it("is ready only while a bot waits and no job is held", async () => {
  expect(await hand(["ready", home])).toBe(1);
  put(botPaths(home).waiting, { until: Date.now() - 1 });
  expect(await hand(["ready", home])).toBe(1);
  put(botPaths(home).waiting, { until: Date.now() + 10_000 });
  expect(await hand(["ready", home])).toBe(0);
  claim({ task: "T", phase: "claiming" });
  expect(await hand(["ready", home])).toBe(0);
  claim({ task: "T", phase: "claimed" });
  expect(await hand(["ready", home])).toBe(1);
  claim(null);
  expect(await hand(["ready", home])).toBe(0);
  expect(await hand(["job", home])).toBe(1);
});

it("is ready with a job in hand while a yes of the owner lets the bot work here, and not a moment longer", async () => {
  const paths = botPaths(home);
  mkdirSync(paths.run, { recursive: true });
  claim({ task: "T", phase: "claimed" });
  expect(await hand(["ready", home])).toBe(1);
  expect(await lettingIn({ paths, now: Date.now }, () => hand(["ready", home]))).toBe(0);
  expect(await hand(["ready", home])).toBe(1);
  await expect(lettingIn({ paths, now: Date.now }, async () => { throw new Error("refused"); })).rejects.toThrow("refused");
  expect(await hand(["ready", home])).toBe(1);
  // The program was killed in the middle: the note runs out.
  await lettingIn({ paths, now: () => Date.now() - 5 * 60_000 }, async () => { expect(await hand(["ready", home])).toBe(1); });
});
