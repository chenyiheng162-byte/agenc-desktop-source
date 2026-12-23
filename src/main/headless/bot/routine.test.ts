/** The question whether the bot shall look by itself: once, and never by a run of a routine. */
import { expect, it } from "vitest";
import type { BotContext } from "./contract.js";
import { inRun, offerRoutine, routineRuns, runGoesOn } from "./routine.js";

const HOUR = 3_600_000;
function computer(name: string) {
  const known = new Set<string>(), clock = { now: Date.UTC(2026, 11, 22, 13, 20) };
  const events = { has: (key: string) => known.has(key), add: (key: string) => { known.add(key); } };
  return { clock, ctx: { paths: { home: name }, now: () => clock.now, events } as unknown as BotContext };
}

it("asks once, in all answers of the turn in which it began, and again after two days", () => {
  const { ctx, clock } = computer("one"), ask = (chat: string, turn?: boolean) => offerRoutine(ctx, chat, "whether it is paid", turn);
  expect(ask("a")).toMatch(/^\n.* Shall I set up a routine that looks every 2 hours whether it is paid\? /);
  clock.now += 40_000;
  expect(ask("a")).not.toBe("");
  // Whoever asks how it stands does not hear it a second time, and another conversation does not at all.
  expect(ask("a", false)).toBe("");
  expect(ask("b")).toBe("");
  clock.now += 20 * HOUR;
  expect(ask("a")).toBe("");
  clock.now += 48 * HOUR;
  expect(ask("b", false)).not.toBe("");
});

it("never asks in a run of a routine, and nowhere while one runs", () => {
  const { ctx, clock } = computer("two");
  routineRuns(ctx, "run");
  expect(offerRoutine(ctx, "run", "whether it is paid")).toBe("");
  expect(offerRoutine(ctx, "a", "whether somebody delivered")).toBe("");
  // The routine was deleted. The conversation that was one of its runs stays one.
  clock.now += 72 * HOUR;
  expect(offerRoutine(ctx, "run", "whether it is paid")).toBe("");
  expect(offerRoutine(ctx, "a", "whether somebody delivered")).not.toBe("");
});

it("is over twenty seconds after its last call, and with a job in hand not before that is handed in", () => {
  const { ctx, clock } = computer("three"), after = (seconds: number) => { clock.now += seconds * 1_000; return inRun(ctx, "chat"); };
  // A call of the person begins no run and brings none back.
  runGoesOn(ctx, "chat", undefined);
  expect(after(0)).toBe(false);
  routineRuns(ctx, "chat");
  expect([after(19), after(1)]).toEqual([true, false]);
  runGoesOn(ctx, "chat", { state: "yours", job: "job-1", round: 0 });
  expect(after(0)).toBe(false);
  routineRuns(ctx, "chat");
  after(15);
  runGoesOn(ctx, "chat", { state: "asked" });
  expect(after(15)).toBe(true);
  runGoesOn(ctx, "chat", { state: "yours", job: "job-1", round: 0 });
  after(300);
  // It looks at something else in between.
  runGoesOn(ctx, "chat", undefined);
  expect(after(290)).toBe(true);
  runGoesOn(ctx, "chat", { state: "sent" });
  expect([after(19), after(1)]).toEqual([true, false]);
  // Nobody hears of a run that broke off in the middle of a job.
  routineRuns(ctx, "chat");
  runGoesOn(ctx, "chat", { state: "yours", job: "job-2", round: 0 });
  expect([after(599), after(1)]).toEqual([true, false]);
});

it("is held up by a job only while that is new: one that takes a day leaves the person their yes after every later run", () => {
  const { ctx, clock } = computer("four"), after = (seconds: number) => { clock.now += seconds * 1_000; return inRun(ctx, "chat"); };
  const looks = (round: number) => { routineRuns(ctx, "chat"); runGoesOn(ctx, "chat", { state: "yours", job: "job-1", round }); };
  looks(0);
  expect(after(300)).toBe(true);
  after(1_500);
  looks(0);
  expect([after(19), after(1)]).toEqual([true, false]);
  // The buyer wants changes. That is new work.
  looks(1);
  expect(after(300)).toBe(true);
});
