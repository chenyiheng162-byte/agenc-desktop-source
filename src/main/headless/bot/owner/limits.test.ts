import { expect, it } from "vitest";
import { firstLimits, limitsLines, proposal } from "./limits.js";

it("speaks of one job as of one", () => {
  const now = Date.UTC(2026, 11, 22, 3), first = firstLimits(now);
  const work = (jobs: number) => limitsLines({ ...first, work: { ...first.work!, jobs } }, now)[0]!.value;
  expect(work(1)).toMatch(/^up to 1 job that pays 0\.50 USDC or more\. /);
  expect(work(3)).toMatch(/^up to 3 jobs that pay 0\.50 USDC or more\. /);
});

it("asks a person who only sells for orders alone, and leaves what they allowed before", () => {
  const now = Date.UTC(2026, 11, 22, 3), off = { limits: null, state: "off" as const, endedBy: null, left: null }, held = { ...firstLimits(now), id: "l", setAt: now - 1 };
  expect(proposal(off, now, "service").work!.kinds).toEqual(["service"]);
  expect(proposal(off, now).work!.kinds).toEqual(["text", "files", "service"]);
  expect(proposal({ ...off, state: "ended", endedBy: "time", limits: { ...held, work: { ...held.work!, kinds: ["text"] } } }, now, "service").work!.kinds).toEqual(["text", "service"]);
});
