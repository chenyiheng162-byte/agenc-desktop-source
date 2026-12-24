import { expect, it } from "vitest";
import type { LimitsView } from "../contract.js";
import { firstLimits, limitsLines, offered, ordersWords, proposal, sameLimits, wished, withOrders } from "./limits.js";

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

const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 22, 3), OFF: LimitsView = { limits: null, state: "off", endedBy: null, left: null };
/** Limits that hold, with what is left of them. */
const on = (limits: Partial<NonNullable<LimitsView["limits"]>>, left: Partial<NonNullable<LimitsView["left"]>> = {}): LimitsView => ({ state: "on", endedBy: null,
  limits: { id: "l", setAt: NOW - DAY, until: NOW + DAY, networkLamports: "20000000", work: null, buy: null, ...limits }, left: { ms: DAY, networkLamports: "20000000", jobs: 0, riskCents: 0, orders: 0, spendCents: 0, ...left } });

it("lets a bot take orders for its service for about a month, ten of them, with three deposits out at most", () => {
  const first = withOrders(OFF, NOW, 30);
  expect(first).toEqual({ until: Date.UTC(2027, 0, 21), networkLamports: "50000000", buy: null, work: { kinds: ["service"], jobs: 10, perJobCents: 30, totalCents: 90, minPayCents: 50 } });
  expect(ordersWords(first)).toBe("up to 10 orders until Jan 21, 00:00 UTC, with at most 0.30 USDC put down for one and 0.90 USDC together");
  // The wallet service takes 31 days at most, by a clock of its own.
  for (const hour of [0, 1, 12, 23.99]) expect(withOrders(OFF, NOW + hour * DAY / 24, 30).until - NOW - hour * DAY / 24).toBeLessThanOrEqual(30 * DAY);
  // Asked again later on the same day it is the same question, and on the next one too.
  expect(withOrders(OFF, NOW + DAY / 4, 30)).toEqual(first);
  expect(sameLimits(withOrders(OFF, NOW + DAY, 30), first)).toBe(true);
  expect(sameLimits(withOrders(OFF, NOW, 40), first)).toBe(false);
  expect([sameLimits(undefined, undefined), sameLimits(undefined, first)]).toEqual([true, false]);
});

it("adds these orders to what holds now, and never gives back what was used of that", () => {
  const work = { kinds: ["text" as const], jobs: 5, perJobCents: 100, totalCents: 500, minPayCents: 75 }, buy = { orders: 4, perOrderCents: 200, totalCents: 700, payAlone: true };
  expect(withOrders(on({ work, buy }, { jobs: 3, riskCents: 250, orders: 2, spendCents: 150 }), NOW, 30)).toEqual({ until: NOW + DAY, networkLamports: "50000000",
    work: { kinds: ["text", "service"], jobs: 10, perJobCents: 100, totalCents: 250, minPayCents: 75 }, buy: { orders: 2, perOrderCents: 150, totalCents: 150, payAlone: true } });
  // Used up is not allowed again, and more than ten stays more than ten.
  expect(withOrders(on({ work: { ...work, jobs: 40 }, buy }, { jobs: 25, riskCents: 500, networkLamports: "90000000" }), NOW, 200)).toEqual({ until: NOW + DAY, networkLamports: "90000000",
    work: { kinds: ["text", "service"], jobs: 25, perJobCents: 200, totalCents: 600, minPayCents: 75 }, buy: null });
  expect(withOrders({ ...on({ work, buy }, { jobs: 3, riskCents: 250, orders: 2, spendCents: 150 }), state: "ended", endedBy: "time" }, NOW, 30)).toEqual(withOrders(OFF, NOW, 30));
});

it("takes limits that came with a service for no answer about other work, and leaves that service what it has", () => {
  const { until, ...first } = withOrders(OFF, NOW, 150), sells = on({ ...first, until }, { jobs: 9, riskCents: 450 }), usual = { kinds: ["text", "files", "service"], jobs: 10, minPayCents: 50 };
  expect(wished(sells, NOW, { totalCents: 300, days: 7 })).toMatchObject({ until: NOW + 7 * DAY, work: { ...usual, perJobCents: 150, totalCents: 300 } });
  expect(wished(sells, NOW, { jobs: 3, kinds: ["text"] })).toMatchObject({ until, work: { kinds: ["text", "service"], jobs: 3, perJobCents: 150, totalCents: 450 } });
  expect(proposal({ ...sells, state: "ended", endedBy: "jobs" }, NOW).work).toEqual({ ...usual, perJobCents: 150, totalCents: 450 });
  // The same once more is the same: orders alone.
  expect(wished({ ...sells, state: "ended", endedBy: "jobs" }, NOW, {}).work).toEqual(first.work);
  expect(wished(sells, NOW, { orders: 2 })).toMatchObject({ until, work: first.work, buy: { orders: 2 } });
  // Limits for other work are what they were, with the kinds in the order somebody named them.
  const text = on({ work: { kinds: ["text"], jobs: 5, perJobCents: 70, totalCents: 210, minPayCents: 75 } }, { jobs: 5, riskCents: 210 });
  expect(wished(text, NOW, { jobs: 6 }).work).toEqual({ kinds: ["text"], jobs: 6, perJobCents: 70, totalCents: 210, minPayCents: 75 });
  expect(wished(text, NOW, { kinds: ["service", "text"] }).work!.kinds).toEqual(["service", "text"]);
});

it("counts limits without a kind that nobody offers any more, and says why where it was the only one", () => {
  const work = { kinds: ["text" as const], jobs: 5, perJobCents: 70, totalCents: 210, minPayCents: 75 }, had = (...kinds: ("text" | "pull_request")[]) => on({ work: { ...work, kinds } }, { jobs: 5, riskCents: 210 });
  const text = had("text");
  expect(offered(text)).toBe(text);
  expect(offered(OFF)).toBe(OFF);
  expect(offered(had("text", "pull_request"))).toEqual(text);
  const none = offered(had("pull_request")), WHY = "The limits allow only jobs that need a pull request on GitHub, and the bot takes no such jobs for now.";
  expect(none).toEqual({ ...text, limits: { ...text.limits, work: null }, note: WHY });
  expect(limitsLines(none.limits!, NOW)[0]).toMatchObject({ label: "Work", value: "takes no jobs", idle: true });
  // What the bot asks for then is the usual work, and what the person allowed for buying stays.
  const buy = { orders: 4, perOrderCents: 200, totalCents: 700, payAlone: true };
  expect(proposal(offered(on({ work: { ...work, kinds: ["pull_request"] }, buy })), NOW)).toEqual({ ...proposal(OFF, NOW), buy });
  expect(wished(none, NOW, { jobs: 3 }).work).toEqual({ ...proposal(OFF, NOW).work, jobs: 3 });
});
