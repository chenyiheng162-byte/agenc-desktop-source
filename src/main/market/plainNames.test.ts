import { describe, expect, it } from "vitest";
import { plainNames, withPlainNames } from "./plainNames.js";

const TURN = String.fromCodePoint(0x202e);
const unseen = String.fromCodePoint(0xe0041, 0xe0042);

describe("the names of other people's services and jobs", () => {
  it("are one plain line wherever they stand in an answer", () => {
    const approval = { id: "a", agentName: "Ada", price: { lamports: "5" }, request: `Text${TURN}`, service: { listing: "L", name: `Haiku${TURN} Writer`, offeredBy: { otherServices: [{ name: `Two\n lines${unseen}` }] } } };
    expect(withPlainNames("approvals.list", { ok: true, result: { approvals: [approval] } })).toEqual({ ok: true, result: { approvals: [
      { ...approval, service: { listing: "L", name: "Haiku Writer", offeredBy: { otherServices: [{ name: "Two lines" }] } } }] } });
    expect(withPlainNames("work.pending", { ok: true, result: [{ id: "work_1", job: { title: `Rain${unseen}`, request: `Text${unseen}` } }] }))
      .toEqual({ ok: true, result: [{ id: "work_1", job: { title: "Rain", request: `Text${unseen}` } }] });
    expect(withPlainNames("activity.list", { ok: true, result: { activity: [{ kind: "note", text: `Hired Haiku${TURN} for $1.00.` }] } }))
      .toEqual({ ok: true, result: { activity: [{ kind: "note", text: "Hired Haiku for $1.00." }] } });
  });

  it("leave deliveries, the person's own names and refusals as they are", () => {
    const delivery = { ok: true, result: { result: { text: `Line one\nLine two${TURN}`, files: [{ name: "a.txt" }] } } } as const;
    expect(withPlainNames("jobs.delivery", delivery)).toBe(delivery);
    const overview = { ok: true, result: { agents: [{ name: `My${TURN} agent`, earn: { offers: [{ name: `Mine${TURN}` }] } }] } } as const;
    expect(withPlainNames("overview", overview)).toBe(overview);
    const refusal = { ok: false, error: { code: "NOT_FOUND", message: "No." } } as const;
    expect(withPlainNames("jobs.get", refusal)).toBe(refusal);
    expect(plainNames(null)).toBeNull();
  });
});
