import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_OPEN, openAsks } from "./asks.js";
import { openEvents } from "./events.js";
import { openNotices } from "./notices.js";
import { usdc } from "../money.js";

let dir: string;
let now = 1_800_000_000_000;
const clock = () => now;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bot-store-")); now = 1_800_000_000_000; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const paid = (signature: string) => ({ type: "paid" as const, signature, slot: 5, paidAt: null, job: "job-1", task: "T", from: "open" as const,
  title: "A haiku", amount: usdc(950_000n), fee: null });

describe("a no", () => {
  it("holds for a day from the no, however long the request waited", () => {
    const asks = openAsks(join(dir, "asks.json"), undefined, clock);
    const input = { kind: "claim" as const, subject: "T", title: "Take it", reason: "", by: "chat", data: null, until: now + 5 * 86_400_000, fingerprint: "same" };
    const ask = asks.open(input);
    now += 30 * 3_600_000;
    asks.patch(ask.id, { state: "declined" });
    now += 60_000;
    expect(() => asks.open(input)).toThrow(/said no/);
    now += 86_400_000;
    expect(asks.open(input).id).not.toBe(ask.id);
  });
  it("is not what silence is, and a delivery nobody answered about is paid by itself", () => {
    const asks = openAsks(join(dir, "asks.json"), undefined, clock);
    const open = (kind: "claim" | "pay") => asks.open({ kind, subject: kind, title: kind, reason: "", by: "chat", data: null, until: now + 1_000 });
    open("claim");
    open("pay");
    now += 2_000;
    expect(asks.expire().map(ask => ask.outcome)).toEqual(["Nobody answered in time. Nothing was sent.", "Nobody answered in time. The delivery is paid by itself now."]);
  });
});

describe("events", () => {
  it("keeps one event per key, also after it was opened again", () => {
    const file = join(dir, "events.jsonl");
    const events = openEvents(file, clock);
    expect(events.add("paid:A", paid("A"))).toMatchObject({ fresh: true, event: { seq: 1 } });
    expect(events.add("paid:A", paid("A"))).toMatchObject({ fresh: false, event: { seq: 1 } });
    events.add("run:1", { type: "run", what: "started" });
    events.close();
    const again = openEvents(file, clock);
    expect(again.has("paid:A")).toBe(true);
    expect(again.add("paid:A", paid("A")).fresh).toBe(false);
    expect(again.add("run:2", { type: "run", what: "woke" }).event.seq).toBe(3);
    expect(again.since(1).map(event => event.key)).toEqual(["run:1", "run:2"]);
    expect(again.last("paid")).toHaveLength(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    again.close();
  });
  it("cuts off half a line that a crash left, and refuses a file that is damaged in the middle", () => {
    const file = join(dir, "events.jsonl");
    const events = openEvents(file, clock);
    events.add("run:1", { type: "run", what: "started" });
    events.close();
    appendFileSync(file, '{"seq":2,"key":"run:2"');
    const again = openEvents(file, clock);
    expect(again.has("run:2")).toBe(false);
    expect(again.add("run:3", { type: "run", what: "woke" }).event.seq).toBe(2);
    again.close();
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
    writeFileSync(file, 'broken\n{"seq":1}\n');
    expect(() => openEvents(file, clock)).toThrow(/damaged/);
  });
  it("forgets old events but never a payment, and not that a routine was offered", () => {
    const file = join(dir, "events.jsonl");
    const rows = Array.from({ length: 4_500 }, (_, i) => JSON.stringify({ seq: i + 1, at: now, key: i ? "run:" + i : "paid:A", ...(i ? { type: "run", what: i === 1 ? "routine_offered" : "woke" } : paid("A")) }));
    writeFileSync(file, rows.join("\n") + "\n", { mode: 0o600 });
    const events = openEvents(file, clock);
    expect([events.has("paid:A"), events.has("run:1"), events.has("run:2")]).toEqual([true, true, false]);
    expect(events.all().length).toBe(2_002);
    expect(events.add("run:new", { type: "run", what: "woke" }).event.seq).toBe(4_501);
    events.close();
  });
});

describe("notices", () => {
  it("offers a payment until somebody says it was written, then never again", () => {
    const events = openEvents(join(dir, "events.jsonl"), clock);
    events.add("paid:A", paid("A"));
    const file = join(dir, "notices.jsonl");
    // The crash between the event and its notice: the notice is made from the event at the next start.
    const notices = openNotices(file, events.all(), clock);
    const [first] = notices.pending();
    expect(first).toMatchObject({ id: "paid:A", text: 'Payment received: 0.95 USDC for "A haiku". It is final.' });
    // Held for the conversation that has it now, offered again when it never reports.
    expect(notices.pending()).toEqual([]);
    now += 61_000;
    expect(notices.pending()).toHaveLength(1);
    notices.shown(["paid:A"]);
    now += 61_000;
    expect(notices.pending()).toEqual([]);
    notices.close();
    const again = openNotices(file, events.all(), clock);
    expect(again.pending()).toEqual([]);
    again.add({ id: "paid:A", kind: "paid", text: "twice" });
    expect(again.pending()).toEqual([]);
    again.close();
    events.close();
  });
  it("lets something newer take the place of one that nobody heard, and says whether that was so", () => {
    const file = join(dir, "notices.jsonl"), notices = openNotices(file, [], clock);
    for (const id of ["a", "b"]) notices.add({ id, kind: "attention", text: `It is ${id}.` });
    expect([notices.unsaid(), notices.unsaid("a"), notices.unsaid("c")]).toEqual([2, 1, 0]);
    expect(notices.drop("a")).toBe("It is a.");
    expect([notices.drop("a"), notices.drop("c"), notices.unsaid("a")]).toEqual([null, null, 0]);
    // An answer takes this one along just now. Whether it arrives is known a moment later.
    expect(notices.pending().map(({ id }) => id)).toEqual(["b"]);
    expect(notices.drop("b")).toBeNull();
    now += 61_000;
    expect(notices.drop("b")).toBe("It is b.");
    notices.close();
    const again = openNotices(file, [], clock);
    expect(again.pending()).toEqual([]);
    again.close();
  });
});

describe("asks", () => {
  const ask = (subject: string, more = {}) => ({ kind: "hire" as const, subject, title: "Hire a writer", reason: "It is above the limits", by: "s1", data: {}, ...more });
  it("keeps one open ask per thing and ends it after its time", () => {
    const changed = vi.fn();
    const book = openAsks(join(dir, "asks.json"), changed, clock);
    const first = book.open(ask("job-1"));
    expect(book.open(ask("job-1")).id).toBe(first.id);
    expect(first.until).toBe(now + 86_400_000);
    now += 86_400_001;
    expect(book.expire()).toMatchObject([{ id: first.id, state: "expired" }]);
    expect(changed.mock.calls.map(([row]) => row.state)).toEqual(["open", "expired"]);
    expect(openAsks(join(dir, "asks.json"), undefined, clock).get(first.id)?.state).toBe("expired");
  });
  it("does not ask the same thing again within a day after a no, but does when it changed", () => {
    const book = openAsks(join(dir, "asks.json"), undefined, clock);
    const first = book.open(ask("job-1", { fingerprint: "a" }));
    book.close(first.id, { state: "declined", outcome: "The owner said no." });
    expect(() => book.open(ask("job-1", { fingerprint: "a" }))).toThrow(/said no/);
    expect(book.open(ask("job-1", { fingerprint: "b" })).id).not.toBe(first.id);
    expect(() => book.open(ask("job-2", { fingerprint: "a" }))).not.toThrow();
  });
  it("cleans the bot's words and keeps the list short", () => {
    const book = openAsks(join(dir, "asks.json"), undefined, clock);
    const long = book.open(ask("x", { title: "T".repeat(200), reason: "a\u0007b" }));
    expect(long.title.length).toBe(60);
    expect(long.reason).toBe("ab");
    for (let i = 1; i < MAX_OPEN; i++) book.open(ask("s" + i));
    expect(() => book.open(ask("one more"))).toThrow(/Too many/);
  });
});
