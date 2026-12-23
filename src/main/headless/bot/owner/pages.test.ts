import { afterEach, describe, expect, it, vi } from "vitest";
import { ENTRY_MS, Interrupted, MIN_COLUMNS, MIN_ROWS, PageOver, Ui, type Body, type FieldPage, type Place, type Status } from "./pages.js";
import { Seat } from "./testing/person.js";

const PLAIN: Status = { wallet: "saved", risk: "At risk 0.30 USDC of 2.00 USDC", canStop: true };
let ui: Ui | null = null;
afterEach(() => { ui?.close(); ui = null; vi.useRealTimers(); });

function sit(size: [number, number] = [70, 24], options: { status?: Status; now?: () => number; place?: Place } = {}): { seat: Seat; ui: Ui } {
  const seat = new Seat(...size);
  ui = new Ui(seat.port, () => options.status ?? PLAIN, options.now, options.place);
  return { seat, ui };
}
const choice = (body: Body | (() => Body) = ["Read this."]) => ({
  title: "A question", body, idleMs: null, options: [
    { key: "n", label: "No", value: "no" as const }, { key: "l", label: "Later", value: "later" as const }, { key: "y", label: "Yes", value: "yes" as const },
  ],
});
const field = (more: Partial<FieldPage> = {}): FieldPage => ({
  title: "Type", body: ["Type something."], label: "Text", hidden: true, max: 20, idleMs: null, hint: (length, note) => note ?? `${length} typed`, ...more,
});

it("tells the terminal nothing that stands in a text", () => {
  const { seat, ui } = sit(), hostile = "One\x1b[3;3HTwo\x9b2JThree\x1b]52;c;QQ==\x07Four\r\x08";
  const from = seat.raw.length;
  void ui.choose({ ...choice([hostile, { text: hostile, tone: "strong" }]), title: hostile, options: [{ key: "n", label: hostile, value: "no" }] }).catch(() => undefined);
  const drawn = seat.raw.slice(from);
  expect(drawn.split("One?[3;3HTwo?2JThree?]52;c;QQ==?Four")).toHaveLength(5);
  for (const sign of ["\x1b[3;3H", "\x9b", "\x1b]52", "\r", "\x08"]) expect(drawn).not.toContain(sign);
});

describe("a choice", () => {
  it("marks the first answer, and Return takes the marked one", async () => {
    const { seat, ui } = sit();
    const answer = ui.choose(choice());
    expect(seat.glass.picked()).toBe("> N  No");
    await seat.choose("\r");
    await expect(answer).resolves.toBe("no");
  });
  it("is answered by its letter, by arrows and by a tap", async () => {
    const { seat, ui } = sit();
    const byLetter = ui.choose(choice());
    await seat.choose("Y");
    await expect(byLetter).resolves.toBe("yes");
    const byArrows = ui.choose(choice());
    await seat.choose("\x1b[B");
    expect(seat.glass.picked()).toBe("> L  Later");
    seat.send("\r");
    await expect(byArrows).resolves.toBe("later");
    const byTap = ui.choose(choice());
    await seat.tap("Yes");
    await expect(byTap).resolves.toBe("yes");
  });
  it("does not take keys that were typed before the page was there", async () => {
    const { seat, ui } = sit();
    let settled = false;
    const answer = ui.choose(choice()).finally(() => { settled = true; });
    seat.send("yyy\r");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    await seat.choose("l");
    await expect(answer).resolves.toBe("later");
  });
  it("shows a long text in parts and takes no yes before the last one was there", async () => {
    const { seat, ui } = sit([60, 18]);
    const lines = Array.from({ length: 30 }, (_, index) => `Line number ${index + 1}.`);
    const answer = ui.choose({ ...choice(lines), needsAll: ["yes"] });
    expect(seat.text).toContain("A question (1/");
    await seat.choose("y");
    expect(seat.prose).toContain("Read all of it first");
    for (let part = 0; part < 10 && !seat.text.includes("Line number 30."); part += 1) seat.send(" ");
    expect(seat.text).toContain("Line number 30.");
    // Another size cuts the parts elsewhere: all of it has to be seen again, from the first part.
    seat.resize(62, 19);
    expect(seat.text).toContain("Line number 1.");
    seat.send("y");
    expect(seat.prose).toContain("Read all of it first");
    for (let part = 0; part < 10 && !seat.text.includes("Line number 30."); part += 1) seat.send(" ");
    seat.send("y");
    await expect(answer).resolves.toBe("yes");
  });
  it("ends by the wall clock, also when the computer slept", async () => {
    let clock = 1_000_000;
    const { ui } = sit([70, 24], { now: () => clock });
    const answer = ui.choose({ ...choice(), expires: { at: clock + 60_000, value: "later" } });
    clock += 3 * 3_600_000;
    await expect(answer).resolves.toBe("later");
    const quiet = ui.choose({ ...choice(), idleMs: 600_000 });
    clock += 3 * 3_600_000;
    await expect(quiet).rejects.toMatchObject({ reason: "idle" });
  });
  it("counts down on its own", async () => {
    let left = 5;
    const { seat, ui } = sit();
    void ui.choose(choice(() => [`${left} seconds left`])).catch(() => undefined);
    expect(seat.text).toContain("5 seconds left");
    left = 4;
    await seat.see("4 seconds left", 3_000);
  });
});

describe("the frame", () => {
  it("fits 70 x 24 and 60 x 18, with the sum at risk and the stop key always in view", async () => {
    for (const size of [[70, 24], [84, 24], [MIN_COLUMNS, MIN_ROWS]] as [number, number][]) {
      const { seat, ui } = sit(size);
      void ui.choose(choice()).catch(() => undefined);
      const lines = seat.glass.lines();
      expect(lines).toHaveLength(size[1]);
      expect(lines[0]).toContain("Wallet: saved");
      expect(lines[1]).toContain("At risk 0.30 USDC of 2.00 USDC");
      expect(lines[1]).toContain("S stops everything");
      expect(lines.join("\n")).toMatch(/^[\n -~]*$/);
      ui.close();
    }
  });
  it("fits a phone held upright, 46 x 30, and folds what is wider", async () => {
    const { seat, ui } = sit([46, 30]);
    const label = "Yes, send all of it to your own wallet, your passphrase comes next";
    void ui.choose({ ...choice(["One sentence that is longer than this narrow window is wide, so it goes on in the next row."]),
      title: "Pay for a very long title that somebody else chose", options: [{ key: "n", label: "No", value: "no" as const }, { key: "y", label, value: "yes" as const }] }).catch(() => undefined);
    for (const words of ["Wallet: saved", "At risk 0.30 USDC of 2.00 USDC", "S stops everything", "Pay for a very long title that somebody else chose",
      "longer than this narrow window is wide, so it goes on in the next row.", label, "Tap one, press its letter, or Return for the marked one."]) expect(seat.prose).toContain(words);
    for (const [columns, rows] of [[45, 30], [46, 29]] as const) {
      seat.resize(columns, rows);
      expect(seat.prose).toContain(`This window is too small: ${columns} x ${rows}.`);
    }
  });
  it("says so when the window is too small, takes no answer, and goes on when it is larger", async () => {
    const { seat, ui } = sit([59, 24]);
    let settled = false;
    const answer = ui.choose(choice()).finally(() => { settled = true; });
    expect(seat.prose).toContain("This window is too small: 59 x 24");
    await seat.choose("y");
    seat.resize(70, 10);
    expect(seat.prose).toContain("too small: 70 x 10");
    seat.send("y");
    seat.resize(20, 6);
    seat.send("\r");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    seat.resize(70, 24);
    expect(seat.text).toContain("A question");
    seat.send("l");
    await expect(answer).resolves.toBe("later");
  });
  it("never cuts what stands above a line of typing", async () => {
    const { seat, ui } = sit([70, 18]);
    const long = Array.from({ length: 14 }, (_, index) => `Row ${index + 1}`);
    const answer = ui.field(field({ body: long }));
    expect(seat.prose).toContain("This window is too small: 70 x 18. It needs 70 x");
    await seat.enter("secret text");
    seat.resize(70, 30);
    expect(seat.text).toContain("Row 14");
    expect(seat.text).toContain("0 typed");
    await seat.enter("now");
    await expect(answer).resolves.toEqual(Buffer.from("now"));
  });
  it("stops everything with one key, but not from a line of typing", async () => {
    const { seat, ui } = sit();
    const page = ui.choose(choice());
    await seat.choose("s");
    await expect(page).rejects.toMatchObject({ reason: "stop" });
    const line = ui.field(field({ hidden: false }));
    expect(seat.text).not.toContain("S stops everything");
    await seat.enter("stop");
    await expect(line).resolves.toEqual(Buffer.from("stop"));
  });
});

describe("a line of typing", () => {
  it("shows a hidden text as a count and keeps it out of everything that is written", async () => {
    const { seat, ui } = sit();
    const answer = ui.field(field());
    await seat.type("hunter2 is it");
    expect(seat.text).toContain("13 typed");
    seat.send("\x7f\x7f\x7f");
    expect(seat.text).toContain("10 typed");
    await seat.enter();
    await expect(answer).resolves.toEqual(Buffer.from("hunter2 is"));
    expect(seat.raw).not.toContain("hunter2");
    for (let at = 0; at + 4 <= 10; at += 1) expect(seat.raw).not.toContain("hunter2 is".slice(at, at + 4));
  });
  it("clears the line for a letter of another alphabet and for the clipboard, and says so", async () => {
    const { seat, ui } = sit();
    const answer = ui.field(field());
    await seat.type("abc");
    seat.send("\xc3\xa4");
    expect(seat.prose).toContain("Only English letters");
    await seat.type("de");
    seat.send("\x1b[200~pasted secret\x1b[201~");
    expect(seat.prose).toContain("Please type it");
    await seat.enter("fg");
    await expect(answer).resolves.toEqual(Buffer.from("fg"));
  });
  it("keeps a line that can be seen when a letter of another alphabet comes, leaves that letter out and says so", async () => {
    const { seat, ui } = sit();
    const answer = ui.field(field({ hidden: false, given: "Short", max: 60 }));
    expect(seat.text).toContain("Text: Short_");
    await seat.type("er caf");
    seat.send("\xc3\xa9");
    expect(seat.prose).toContain("Only English letters, digits, spaces and signs work here.");
    expect(seat.prose).not.toContain("empty again");
    expect(seat.text).toContain("Text: Shorter caf_");
    await seat.enter("e");
    await expect(answer).resolves.toEqual(Buffer.from("Shorter cafe"));
  });
  it("shows every row of a long line, not only its end", async () => {
    const { seat, ui } = sit([46, 30]);
    const words = "All lines should rhyme, please, and the last one should name the pier in winter.";
    const answer = ui.field(field({ hidden: false, max: 300 }));
    await seat.type(words);
    expect(seat.text.replace(/\s+/g, "")).toContain(`Text:${words.replace(/\s+/g, "")}_`);
    await seat.enter();
    await expect(answer).resolves.toEqual(Buffer.from(words));
  });
  it("throws away what was typed and left standing for ten minutes, also on a page that waits longer, and tells the other windows", async () => {
    let clock = 1_000_000;
    const entry = vi.fn();
    const { seat, ui } = sit([70, 24], { now: () => clock, place: { touched: () => undefined, standing: () => "here", resized: () => undefined, entry } });
    const answer = ui.field(field());
    await seat.type("half a pass");
    clock += ENTRY_MS - 1_000;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(seat.text).toContain("11 typed");
    expect(entry.mock.calls).toEqual([[true]]);
    clock += 1_000;
    await seat.see("Nobody typed for a while, so the line is empty again.", 3_000);
    expect(entry.mock.calls).toEqual([[true], [false]]);
    await seat.enter("whole");
    await expect(answer).resolves.toEqual(Buffer.from("whole"));
  });
  it("does the same when a key is the first thing after a sleep, before any clock has run", async () => {
    let clock = 1_000_000;
    const { seat, ui } = sit([70, 24], { now: () => clock });
    const answer = ui.field(field());
    await seat.type("half a pas");
    clock += 3 * 3_600_000;
    // Pressed before the computer fell asleep, and read only now.
    seat.send("s");
    await seat.see("Nobody typed for a while, so the line is empty again.");
    await seat.enter("whole");
    await expect(answer).resolves.toEqual(Buffer.from("whole"));
  });
  it("is over after a sleep that is longer than the page waits, whatever key comes first", async () => {
    let clock = 1_000_000;
    const { seat, ui } = sit([70, 24], { now: () => clock });
    const typing = ui.field(field({ idleMs: ENTRY_MS }));
    await seat.type("half a pas");
    clock += 3 * 3_600_000;
    seat.send("s");
    await expect(typing).rejects.toMatchObject({ reason: "idle" });
    const asked = ui.choose({ ...choice(), idleMs: ENTRY_MS });
    await seat.see("A question");
    await new Promise((resolve) => setTimeout(resolve, 450));
    clock += 3 * 3_600_000;
    seat.send("y");
    await expect(asked).rejects.toMatchObject({ reason: "idle" });
  });
  it("takes the clipboard where a page allows it", async () => {
    const { seat, ui } = sit();
    const answer = ui.field(field({ hidden: false, paste: true, max: 60 }));
    seat.send("\x1b[200~US517G59\x1b[201~\r");
    await expect(answer).resolves.toEqual(Buffer.from("US517G59"));
  });
  it("goes back on an empty line, and hands typing ahead to the next line only", async () => {
    const { seat, ui } = sit();
    const first = ui.field(field());
    await seat.enter();
    await expect(first).resolves.toBeNull();
    const second = ui.field(field());
    seat.send("one\rtwo");
    await expect(second).resolves.toEqual(Buffer.from("one"));
    const third = ui.field(field());
    seat.send("\r");
    await expect(third).resolves.toEqual(Buffer.from("two"));
    ui.busy("Working", ["Wait."]);
    seat.send("\r\r");
    const fourth = ui.field(field());
    await seat.enter("x");
    await expect(fourth).resolves.toEqual(Buffer.from("x"));
  });
});

describe("endings", () => {
  it("is an ending and never an answer when the window goes or Ctrl+C is pressed", async () => {
    const { seat, ui } = sit();
    const gone = ui.choose(choice());
    seat.hangUp();
    await expect(gone).rejects.toMatchObject({ reason: "gone" });
    await expect(ui.field(field())).rejects.toBeInstanceOf(Interrupted);
    const other = sit();
    const quit = other.ui.field(field());
    other.seat.send("half\x03");
    await expect(quit).rejects.toMatchObject({ reason: "quit" });
  });
  it("keeps a Ctrl+C that was pressed while the program worked", async () => {
    const { seat, ui } = sit();
    ui.busy("Working", ["Wait."]);
    seat.send("\x03");
    await expect(ui.choose(choice())).rejects.toMatchObject({ reason: "quit" });
  });
  it("ends once what the page is about has changed, and what was typed counts for nothing", async () => {
    const { seat, ui } = sit();
    let changed = false;
    const line = ui.field(field({ over: () => changed }));
    await seat.type("half");
    changed = true;
    seat.send("\r");
    await expect(line).rejects.toBeInstanceOf(PageOver);
    changed = false;
    const page = ui.choose({ ...choice(), over: () => changed });
    changed = true;
    // By itself, without a key.
    await expect(page).rejects.toBeInstanceOf(PageOver);
  });
  it("leaves when the person goes on in another window", async () => {
    let standing: "here" | "elsewhere" = "here";
    const touched = vi.fn();
    const { seat, ui } = sit([70, 24], { place: { touched, standing: () => standing, resized: () => undefined, entry: () => undefined } });
    const page = ui.field(field());
    await seat.type("half a pass");
    expect(touched).toHaveBeenCalled();
    standing = "elsewhere";
    await expect(page).rejects.toMatchObject({ reason: "elsewhere" });
  });
});
