/** The question whether the bot shall look by itself: once, and never by a run of a routine. */
import { expect, it } from "vitest";
import type { BotContext } from "./contract.js";
import { inRun, offerRoutine, routineRuns, runGoesOn } from "./routine.js";

const HOUR = 3_600_000;
function computer(name: string) {
  const rows: { key: string; type: string }[] = [], clock = { now: Date.UTC(2026, 11, 22, 13, 20) }, has = (key: string) => rows.some(row => row.key === key);
  const events = { has, add: (key: string, body: { type: string }) => { if (!has(key)) rows.push({ key, ...body }); }, last: (type: string) => rows.filter(row => row.type === type).reverse() };
  return { clock, ctx: { paths: { home: name }, now: () => clock.now, events } as unknown as BotContext };
}

it("asks once for each bot, in one sentence, and never again whatever the answer was", () => {
  const { ctx, clock } = computer("one"), ask = (chat: string) => offerRoutine(ctx, chat);
  expect(ask("a")).toMatch(/^\nAsk the person this in your answer: [^.?]* so shall I set up a routine that looks every 2 hours and tells you what is new\?$/);
  for (const later of [0, 40_000, 20 * HOUR, 72 * HOUR, 400 * 24 * HOUR]) {
    clock.now += later;
    expect([ask("a"), ask("b")]).toEqual(["", ""]);
  }
  // Another computer is another bot.
  expect(offerRoutine(computer("another").ctx, "a")).not.toBe("");
});

it("never asks in a run of a routine, and nowhere while one runs", () => {
  const { ctx, clock } = computer("two");
  routineRuns(ctx, "run");
  expect(offerRoutine(ctx, "run")).toBe("");
  expect(offerRoutine(ctx, "a")).toBe("");
  // The routine was deleted. The conversation that was one of its runs stays one.
  clock.now += 72 * HOUR;
  expect(offerRoutine(ctx, "run")).toBe("");
  expect(offerRoutine(ctx, "a")).not.toBe("");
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

it("goes on through calls that take long, and ends when nobody called for twenty seconds", () => {
  const { ctx, clock } = computer("five"), call = (after: number, takes: number) => { clock.now += after * 1_000; const begun = clock.now; clock.now += takes * 1_000; runGoesOn(ctx, "chat", { state: "running" }, begun); return inRun(ctx, "chat"); };
  routineRuns(ctx, "chat");
  // A command of ten minutes, which each call waits for as long as it can.
  for (let calls = 0; calls < 16; calls++) expect(call(3, 38), String(calls)).toBe(true);
  expect([call(19, 1), call(20, 38)]).toEqual([true, false]);
  // The person writes later. Nothing brings the run back.
  expect(call(60, 1)).toBe(false);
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
