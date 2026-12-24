// A deadline is typed on the person's own clock. What is kept and sent is the second it always was, written in UTC
// without a zone: a draft or a listed request from before means the same moment, wherever it is opened.
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clockChangeNote, deadlineFromLocal, deadlineMs, deadlineToLocal } from "../src/renderer/src/components/market/localDeadline.js";
import { BriefFields, useBriefFields } from "../src/renderer/src/components/market/JobTerms.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const zone = process.env.TZ;
const inZone = (name: string) => { process.env.TZ = name; };
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe("the same second as before, typed in the person's time", () => {
  it.each([
    ["Europe/Paris", "2026-12-23T03:52", "2026-12-23T02:52"],
    ["Europe/Paris", "2026-07-01T03:52:11", "2026-07-01T01:52:11"],
    ["America/New_York", "2026-12-23T03:52", "2026-12-23T08:52"],
    ["America/New_York", "2026-07-01T23:30", "2026-07-02T03:30"],
    ["Asia/Kolkata", "2026-12-23T03:52", "2026-12-22T22:22"],
    ["UTC", "2026-12-23T03:52:11", "2026-12-23T03:52:11"],
  ])("in %s %s is kept as %s, and shown as typed", (name, typed, kept) => {
    inZone(name);
    expect(deadlineFromLocal(typed)).toBe(kept);
    expect(deadlineToLocal(kept)).toBe(typed);
    expect(clockChangeNote(typed, kept)).toBeNull();
    // What is sent: the seconds since 1970 of the kept text, read as UTC, as it always was.
    expect(deadlineMs(kept)).toBe(Date.parse(`${kept}Z`));
    expect(deadlineMs(kept)).toBe(new Date(typed).getTime());
  });

  it("opens a draft kept in one zone as the same moment in another", () => {
    const kept = "2026-12-23T02:52";
    inZone("Europe/Paris");
    expect(deadlineToLocal(kept)).toBe("2026-12-23T03:52");
    inZone("America/New_York");
    expect(deadlineToLocal(kept)).toBe("2026-12-22T21:52");
    expect(deadlineFromLocal(deadlineToLocal(kept))).toBe(kept);
  });

  it("keeps no date and a text that is none as they are", () => {
    for (const text of ["", "12026-01-01T00:00", "nonsense"]) {
      expect(deadlineFromLocal(text)).toBe(text);
      expect(deadlineToLocal(text)).toBe(text);
      expect(clockChangeNote(text, text)).toBeNull();
    }
  });
});

describe("the days when the clocks change", () => {
  it.each([
    // Skipped: the time an hour later counts, on the same day.
    ["Europe/Paris", "2027-03-28T02:30", "2027-03-28T01:30", "2:30 AM does not exist on Mar 28, the clocks go forward then. 3:30 AM counts."],
    ["America/New_York", "2027-03-14T02:30", "2027-03-14T07:30", "2:30 AM does not exist on Mar 14, the clocks go forward then. 3:30 AM counts."],
    // Twice: the first one counts.
    ["Europe/Paris", "2026-10-25T02:30", "2026-10-25T00:30", "2:30 AM comes twice on Oct 25, the clocks go back then. The first one counts."],
    ["America/New_York", "2026-11-01T01:30", "2026-11-01T05:30", "1:30 AM comes twice on Nov 1, the clocks go back then. The first one counts."],
    // Half an hour, on Lord Howe Island.
    ["Australia/Lord_Howe", "2026-10-04T02:15", "2026-10-03T15:45", "2:15 AM does not exist on Oct 4, the clocks go forward then. 2:45 AM counts."],
    // At midnight: the hour that is skipped starts the day, and the day stays.
    ["Africa/Cairo", "2026-04-24T00:30", "2026-04-23T22:30", "12:30 AM does not exist on Apr 24, the clocks go forward then. 1:30 AM counts."],
  ])("in %s %s is kept as %s and says so", (name, typed, kept, note) => {
    inZone(name);
    expect(deadlineFromLocal(typed)).toBe(kept);
    expect(clockChangeNote(typed, kept)).toBe(note);
  });

  it("says that the second one counts where a kept deadline is the second", () => {
    inZone("Europe/Paris");
    const kept = "2026-10-25T01:30";
    expect(deadlineToLocal(kept)).toBe("2026-10-25T02:30");
    expect(clockChangeNote("2026-10-25T02:30", kept)).toBe("2:30 AM comes twice on Oct 25, the clocks go back then. The second one counts.");
  });

  it("names the day where another day counts", () => {
    // Samoa had no December 30 in 2011. No clock does this now, so the words are what is held here.
    inZone("Pacific/Apia");
    const kept = deadlineFromLocal("2011-12-30T10:00");
    expect(clockChangeNote("2011-12-30T10:00", kept)).toBe("10:00 AM does not exist on Dec 30, the clocks go forward then. Dec 31, 10:00 AM counts.");
  });

  it("says nothing while a year is typed digit by digit, when clocks still ran on their town's own time", () => {
    for (const name of ["Europe/Paris", "America/New_York", "Asia/Kolkata"]) {
      inZone(name);
      for (const year of ["0002", "0020", "0202", "2026"])
        expect(clockChangeNote(`${year}-12-23T03:52`, deadlineFromLocal(`${year}-12-23T03:52`)), `${name} ${year}`).toBeNull();
    }
  });

  it("says nothing an hour before and after, and on every hour of an ordinary day", () => {
    inZone("Europe/Paris");
    for (const typed of ["2027-03-28T01:59", "2027-03-28T03:00", "2026-10-25T01:59", "2026-10-25T03:00"])
      expect(clockChangeNote(typed, deadlineFromLocal(typed)), typed).toBeNull();
    for (let hour = 0; hour < 24; hour++) {
      const typed = `2026-12-23T${String(hour).padStart(2, "0")}:30`;
      expect(clockChangeNote(typed, deadlineFromLocal(typed)), typed).toBeNull();
    }
  });
});

describe("the field in the form", () => {
  let root: Root | undefined, dom: MiniDom;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 1) });
    dom = installMiniDom();
  });
  afterEach(async () => { await act(async () => root?.unmount()); root = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

  let fields: ReturnType<typeof useBriefFields>;
  function Form({ date }: { date: string }) {
    fields = useBriefFields({ request: "", criteria: "", date, reviewText: "1", reviewUnit: "86400" });
    return createElement(BriefFields, { fields, busy: false, hire: true });
  }
  const open = async (date = "") => {
    const box = dom.document.body.appendChild(dom.document.createElement("div")) as MiniElement;
    // React looks at the document once, when it is loaded.
    root = (await import("react-dom/client")).createRoot(box as never);
    await act(async () => root!.render(createElement(Form, { date })));
    return box;
  };
  const input = (box: MiniElement) => box.querySelector("input")! as MiniElement & { value: string };
  const type = async (box: MiniElement, value: string) => {
    await act(async () => { const field = Object.assign(input(box), { type: "datetime-local" }); field.value = value; field.dispatchEvent(new MiniEvent("input")); });
  };

  it("shows a saved draft on the person's clock and leaves the draft as it is", async () => {
    inZone("Europe/Paris");
    const box = await open("2026-12-23T02:52");
    expect(box.textContent).toContain("Deliver by (your time)");
    expect(box.textContent).not.toContain("UTC");
    expect(input(box).value).toBe("2026-12-23T03:52");
    expect(fields.date).toBe("2026-12-23T02:52");
    expect(fields.params.deadline).toBe(Date.UTC(2026, 11, 23, 2, 52) / 1000);
  });

  it("sends the second of what was typed, in two zones", async () => {
    for (const [name, hourUtc] of [["Europe/Paris", 8], ["America/New_York", 14]] as const) {
      inZone(name);
      const box = await open();
      await type(box, "2026-12-23T09:00");
      expect(input(box).value).toBe("2026-12-23T09:00");
      expect(fields.date).toBe(`2026-12-23T${String(hourUtc).padStart(2, "0")}:00`);
      expect(fields.params.deadline).toBe(Date.UTC(2026, 11, 23, hourUtc) / 1000);
      expect(fields.problem).toBeNull();
      await act(async () => root!.unmount());
    }
  });

  it("does not rewrite a time the clocks skip, and says which one counts", async () => {
    inZone("Europe/Paris");
    const box = await open();
    await type(box, "2027-03-28T02:30");
    expect(input(box).value).toBe("2027-03-28T02:30");
    expect(box.textContent).toContain("2:30 AM does not exist on Mar 28, the clocks go forward then. 3:30 AM counts.");
    expect(fields.params.deadline).toBe(Date.UTC(2027, 2, 28, 1, 30) / 1000);
    await type(box, "2027-03-28T04:30");
    expect(box.textContent).not.toContain("does not exist");
  });

  it("keeps still under the hands of a person who types the year over", async () => {
    inZone("America/New_York");
    const box = await open("2026-12-23T08:52");
    for (const year of ["0002", "0020", "0202", "2027"]) {
      await type(box, `${year}-12-23T03:52`);
      expect(input(box).value).toBe(`${year}-12-23T03:52`);
      expect(box.textContent).not.toMatch(/does not exist|comes twice/);
    }
    expect(fields.date).toBe("2027-12-23T08:52");
  });
});
