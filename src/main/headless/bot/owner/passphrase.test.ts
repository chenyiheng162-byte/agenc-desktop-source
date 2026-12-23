import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ui } from "./pages.js";
import { newPassphrase } from "./passphrase.js";
import { Seat } from "./testing/person.js";

vi.setConfig({ testTimeout: 30_000 });
const GOOD = "correct Horse battery 9";
let seat: Seat;
let ui: Ui;
beforeEach(() => {
  seat = new Seat(60, 18);
  ui = new Ui(seat.port, () => ({ wallet: "none yet", risk: null, canStop: false }));
});
afterEach(() => ui.close());

describe("a new passphrase", () => {
  it("is typed twice, and starts again when the two differ or the first is weak", async () => {
    const made = newPassphrase(ui, 60_000);
    await seat.see("first time");
    await seat.enter("short one");
    await seat.see(/at least \d+/);
    await seat.see("first time");
    await seat.enter(GOOD);
    await seat.see("second time");
    // A phone likes to start with a capital letter.
    await seat.enter("Correct Horse battery 9");
    await seat.see("The two were not the same. Nothing was saved.");
    await seat.enter(GOOD);
    await seat.see("second time");
    await seat.enter(GOOD);
    expect((await made)?.toString()).toBe(GOOD);
    expect(seat.raw).not.toContain("Horse");
    expect(seat.raw).not.toContain("too small");
  });
  it("is never taken from the clipboard, where the bot could read it", async () => {
    const made = newPassphrase(ui, 60_000);
    await seat.see("first time");
    seat.send(`\x1b[200~${GOOD}\x1b[201~`);
    await seat.see("Please type it. Nothing is taken from the clipboard.");
    await seat.enter();
    expect(await made).toBeNull();
  });
  it("goes one step back on an empty line, and ends on the next one", async () => {
    const made = newPassphrase(ui, 60_000);
    await seat.see("first time");
    await seat.enter(GOOD);
    await seat.see("second time");
    await seat.enter();
    await seat.see("first time");
    expect(seat.text).toContain("Nothing typed yet.");
    await seat.enter();
    expect(await made).toBeNull();
  });
});
