import { describe, expect, it } from "vitest";
import { finishBy, heldStep, LANDING_SECS, returnIsFree, type HeldFacts, type HeldTimes } from "./times.js";

const CLAIMED = 1_800_000_000;
const HOUR = 3_600;
const times = (over: Partial<HeldTimes> = {}): HeldTimes => ({ releaseBy: CLAIMED + HOUR, deadline: CLAIMED + 24 * HOUR, depositOut: true, expired: false, ...over });
const facts = (over: Partial<HeldFacts> = {}): HeldFacts => ({ times: times(), ready: false, cannot: false, ...over });
/** The step `minutes` after the claim. */
const at = (minutes: number, over: Partial<HeldFacts> = {}) => heldStep(facts(over), CLAIMED + minutes * 60);

describe("a job in hand", () => {
  it("gives the bot 50 minutes, then hands the job back while the deposit still returns", () => {
    expect(at(0)).toEqual({ do: "work", until: CLAIMED + 50 * 60 });
    expect(at(49)).toEqual({ do: "work", until: CLAIMED + 50 * 60 });
    expect(at(50)).toEqual({ do: "give_back", depositReturns: true, why: "hour_over" });
    // As long as the return can still land.
    expect(at(58)).toEqual({ do: "give_back", depositReturns: true, why: "hour_over" });
  });

  it("sends a finished result first, at any time until the deadline", () => {
    for (const minutes of [1, 55, 61, 600, 24 * 60 - 1]) expect(at(minutes, { ready: true })).toEqual({ do: "send" });
    expect(at(24 * 60, { ready: true })).toEqual({ do: "give_back", depositReturns: false, why: "deadline_over" });
  });

  it("gives back at once what the bot cannot do, while that costs nothing", () => {
    expect(at(3, { cannot: true })).toEqual({ do: "give_back", depositReturns: true, why: "cannot" });
    expect(at(58, { cannot: true })).toEqual({ do: "give_back", depositReturns: true, why: "cannot" });
  });

  it("keeps trying after the free hour, since only a delivery brings the deposit back", () => {
    expect(at(59)).toEqual({ do: "work", until: CLAIMED + 24 * HOUR - 300 });
    expect(at(90, { cannot: true })).toEqual({ do: "work", until: CLAIMED + 24 * HOUR - 300 });
    // To the last minute: a result a minute before the deadline still saves it.
    expect(at(24 * 60 - 2)).toEqual({ do: "work", until: CLAIMED + 24 * HOUR });
  });

  it("closes a job whose deadline a sleep used up, so that its rent comes back and the next one can start", () => {
    expect(at(24 * 60)).toEqual({ do: "give_back", depositReturns: false, why: "deadline_over" });
    expect(at(26 * 60, { times: times({ expired: true }) })).toEqual({ do: "close" });
    // Also with a result in hand: it is not taken any more.
    expect(at(26 * 60, { times: times({ expired: true }), ready: true })).toEqual({ do: "close" });
  });

  it("ends a short job before its deadline, inside the free hour", () => {
    const short = { times: times({ deadline: CLAIMED + 35 * 60 }) };
    expect(at(0, short)).toEqual({ do: "work", until: CLAIMED + 30 * 60 });
    expect(at(30, short)).toEqual({ do: "give_back", depositReturns: true, why: "deadline_near" });
    expect(at(35, short)).toEqual({ do: "give_back", depositReturns: true, why: "deadline_over" });
  });

  it("risks nothing with changes: the deposit came back with the first delivery", () => {
    const changes = { times: times({ depositOut: false, deadline: CLAIMED + 48 * HOUR }) };
    expect(at(30 * 60, changes)).toEqual({ do: "work", until: CLAIMED + 48 * HOUR - 300 });
    expect(at(30 * 60, { ...changes, cannot: true })).toEqual({ do: "give_back", depositReturns: true, why: "cannot" });
    expect(at(48 * 60 - 4, changes)).toEqual({ do: "give_back", depositReturns: true, why: "deadline_near" });
  });

  it("works on a contest entry until its deadline, since such an entry cannot be given back", () => {
    const contest = { times: times({ releaseBy: null }) };
    expect(at(55, contest)).toEqual({ do: "work", until: CLAIMED + 24 * HOUR - 300 });
    expect(at(55, { ...contest, cannot: true })).toEqual({ do: "work", until: CLAIMED + 24 * HOUR - 300 });
    expect(at(24 * 60, contest)).toEqual({ do: "work", until: null });
  });

  it("has no end to name for a job without a deadline once the free hour is over", () => {
    const open = { times: times({ deadline: 0 }) };
    expect(at(0, open)).toEqual({ do: "work", until: CLAIMED + 50 * 60 });
    expect(at(59, open)).toEqual({ do: "work", until: null });
  });

  it("never loses a deposit the bot could still have back, whatever the minute it wakes up in", () => {
    for (let minute = 0; minute <= 26 * 60; minute++) {
      for (const cannot of [false, true]) {
        const step = at(minute, { cannot });
        const free = returnIsFree(times(), CLAIMED + minute * 60);
        if (step.do === "give_back") expect(step.depositReturns, `minute ${minute}`).toBe(free);
        // While the return is free nobody waits past the point where it still lands.
        if (free && step.do === "work") expect(step.until! + LANDING_SECS).toBeLessThanOrEqual(CLAIMED + HOUR);
        // Once it is not, the job stays open as long as a delivery can still bring the deposit back.
        if (!free && minute < 24 * 60) expect(step.do).toBe("work");
      }
    }
  });
});

it("tells the bot a time it can keep, never one that has passed", () => {
  expect(finishBy(times(), CLAIMED)).toBe(CLAIMED + 50 * 60);
  expect(finishBy(times(), CLAIMED + 2 * HOUR)).toBe(CLAIMED + 24 * HOUR - 300);
  expect(finishBy(times({ deadline: 0, depositOut: false }), CLAIMED)).toBeNull();
});
