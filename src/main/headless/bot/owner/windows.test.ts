/**
 * `agenc-market owner --open` as a bot runs it, on displays the test made: one, two, none, a small one. Whether a screen
 * is open is always the word of the program in it, never of a window that stands there.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { botPaths } from "../paths.js";
import { COMMAND } from "../words.js";
import { Home } from "./home.js";
import { buildPrograms, Computer } from "./testing/person.js";
import { Room, type RoomWindow } from "./testing/room.js";
import { digitsOf, openingWords, pickDisplay, screenAnswers, Windows } from "./windows.js";
import { cookieFor, lookAround } from "./x11.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let base: string;
let programs: ReturnType<typeof buildPrograms>;
let computer: Computer;
let room: Room;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "agenc-open-"));
  programs = buildPrograms(base);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  room = new Room(mkdtempSync(join(tmpdir(), "ag-room-")), join(base, "terminal.py"));
  computer = new Computer(base, programs);
  Object.assign(computer.env, room.env);
});
afterEach(async () => { await room.close(); });

const open = (...more: string[]) => computer.run("owner", "--open", ...more);
const state = async (): Promise<string> => (JSON.parse((await computer.run("owner", "--state")).out) as { state: string }).state;
const digits = (window: RoomWindow): string => /^AgenC (\d{4}) - /.exec(window.glass.title)![1]!;
/** The one window there is, once its page stands there. */
async function theWindow(): Promise<RoomWindow> {
  await vi.waitFor(() => expect(room.open).toHaveLength(1), { timeout: 20_000 });
  const [window] = room.open;
  await window!.see("Set up the wallet for your bot");
  return window!;
}

describe("on the only display", () => {
  it("opens one window with letters that fill it, says its four digits, and the title names the state", async () => {
    room.display(1);
    const { status, out } = await open();
    expect(status).toBe(0);
    const window = await theWindow();
    expect(window.display).toBe(":1");
    expect(window.glass.columns).toBeGreaterThanOrEqual(84);
    expect(window.glass.rows).toBeGreaterThanOrEqual(24);
    expect(window.glass.title).toMatch(/^AgenC \d{4} - waiting for you$/);
    expect(out).toContain("The AgenC screen is open on display :1.");
    expect(out).toContain("open Computer in the Grok app, press Take Control");
    // The person finds the window by its digits in their own view. Nobody claims to know what they see.
    expect(out).toContain(`look for the window whose title begins with "AgenC ${digits(window)}". Compare the four digits before you type anything`);
    expect(window.glass.lines()[0]).toMatch(new RegExp(`^ AgenC Market screen ${digits(window)} +Wallet: none yet`));
    expect(window.prose).toContain(`Your bot told you four digits in the chat. This window has ${digits(window)}. If they differ, type nothing here.`);
    expect(await state()).toBe("waiting");
  });

  it("closes by itself when the program in it ends, and the title said so before", async () => {
    room.display(1);
    await open();
    const window = await theWindow();
    await window.choose("3");
    expect(await window.closed).toBe(0);
    expect(window.glass.title).toMatch(/^AgenC \d{4} - closed$/);
    await vi.waitFor(() => expect(room.open).toHaveLength(0));
    expect(await state()).toBe("closed");
  });

  it("takes a new window's place when nobody typed in the old one, so there is one at most", async () => {
    room.display(1);
    await open();
    const first = await theWindow();
    const { out } = await open();
    await first.closed;
    const second = await theWindow();
    expect(second).not.toBe(first);
    expect(out).toContain(`"AgenC ${digits(second)}"`);
  });

  it("leaves a window alone in which somebody typed just now, and says which one it is", async () => {
    room.display(1);
    await open();
    const window = await theWindow();
    await window.choose("1");
    await window.see("Your passphrase, first time");
    await window.type("half a pass");
    const { status, out } = await open();
    expect(status).toBe(0);
    expect(out).toContain("somebody typed in it just now.");
    expect(out).toContain(`"AgenC ${digits(window)}"`);
    expect(room.open).toEqual([window]);
    expect(window.text).toContain("11 letters typed.");
  });

  it("makes its letters smaller until every page fits on a small display", async () => {
    room.display(1, { size: [720, 480] });
    const { out } = await open();
    const window = await theWindow();
    expect(room.opened.length).toBeGreaterThan(1);
    expect(room.opened.length).toBeLessThanOrEqual(3);
    expect(window.glass.columns).toBeGreaterThanOrEqual(84);
    expect(window.glass.rows).toBeGreaterThanOrEqual(24);
    expect(out).toContain(`"AgenC ${digits(window)}"`);
  });
});

describe("a window that outlived its program", () => {
  it("does not count as open: the title still says waiting, and a new window opens", async () => {
    room.display(1);
    await open();
    const old = await theWindow();
    old.hold();
    await old.kill();
    // What the owner of the pilot saw: a window that looks ready, with nobody behind it.
    expect(room.open).toEqual([old]);
    expect(old.glass.title).toMatch(/waiting for you$/);
    expect(await state()).toBe("closed");
    expect(await screenAnswers(new Home(botPaths(computer.home)))).toBe(false);
    const { status, out } = await open();
    expect(status).toBe(0);
    const fresh = room.open.find((window) => window !== old)!;
    await fresh.see("Set up the wallet for your bot");
    expect(out).toContain(`"AgenC ${digits(fresh)}"`);
    expect(digits(fresh)).not.toBe(digits(old));
    expect(await screenAnswers(new Home(botPaths(computer.home)))).toBe(true);
  });

  it("does not count while its program is stopped, and gives way when it runs again", async () => {
    room.display(1);
    await open();
    const old = await theWindow();
    old.freeze(true);
    expect(await screenAnswers(new Home(botPaths(computer.home)))).toBe(false);
    await open();
    await vi.waitFor(() => expect(room.open).toHaveLength(2));
    old.freeze(false);
    await old.closed;
    const window = await theWindow();
    expect(window).not.toBe(old);
  });
});

describe("with two displays", () => {
  beforeEach(() => {
    room.display(1, { size: [1280, 800], others: ["Terminal", "Files"] });
    room.display(2, { size: [1440, 900], others: ["Chromium"] });
  });
  const LIST = [
    "This computer has 2 displays, and the person sees one of them. Nothing was opened.",
    ":1  1280 x 800, Xfwm4, windows: Terminal, Files",
    ":2  1440 x 900, Xfwm4, windows: Chromium",
    `Take a screenshot of your own screen, find which display it is, and run: ${COMMAND} owner --open --display :N`,
    "If you cannot tell, open it on :1 now and tell the person its four digits. Only they can say whether they see that window. When they do not, open it on the next display.",
  ].join("\n");

  it("opens nothing, lists them, and opens on the one the bot names", async () => {
    expect(await open()).toEqual({ status: 1, out: LIST });
    expect(room.opened).toEqual([]);
    expect(await open("--display", ":7")).toEqual({ status: 1, out: LIST.replace(/^.*\n/, "There is no such display. Nothing was opened. These are there:\n") });
    const { status, out } = await open("--display", ":2");
    expect(status).toBe(0);
    expect(out).toContain("The AgenC screen is open on display :2.");
    // The exact command for the other one, for a person who does not see this window.
    expect(out).toContain(`When they do not see that window, run ${COMMAND} owner --open --display :1 and tell them the new digits.`);
    const window = await theWindow();
    expect(window.display).toBe(":2");
    expect(room.opened.every(({ display }) => display === ":2")).toBe(true);
  });

  it("remembers the display on which the owner typed something, not one on which a window only stood", async () => {
    await open("--display", ":1");
    const wrong = await theWindow();
    await wrong.hangUp();
    expect((await open()).out).toBe(LIST);
    // The bot looked again. Here the owner answers.
    await open("--display", ":2");
    const right = await theWindow();
    await right.choose("3");
    await right.closed;
    const { status, out } = await open();
    expect(status).toBe(0);
    expect(out).toContain("open on display :2");
    expect((await theWindow()).display).toBe(":2");
    // After a new start of the computer the same number can be another display.
    await computer.run("owner", "--open", "--display", ":2");
    const file = join(computer.home, "state", "screen.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), boot: "another start" }));
    for (const window of room.open) await window.hangUp();
    expect((await open()).out).toBe(LIST);
  });

  it("does not take a window away from somebody who types, also when another bot names another display", async () => {
    // Every program here goes by this clock.
    const clock = join(room.folder, "clock");
    const minutes = (ahead: number) => writeFileSync(clock, String(ahead * 60_000));
    minutes(0);
    Object.assign(computer.env, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require ${resolve("src/main/headless/bot/testing/clock.cjs")}`.trim(), AGENC_TEST_CLOCK: clock });
    await open("--display", ":2");
    const window = await theWindow();
    await window.choose("1");
    await window.see("Your passphrase, first time");
    await window.type("half a pass");
    const { status, out } = await open("--display", ":1");
    expect(status).toBe(0);
    expect(out).toContain("The AgenC screen is open already on display :2, and somebody typed in it just now.");
    expect(room.open).toEqual([window]);
    await window.see("11 letters typed.");
    // Also when the last letter came a good while ago: the line is still there.
    minutes(5);
    expect((await open("--display", ":1")).out).toContain("open already on display :2");
    await window.see("11 letters typed.");
    // Nothing stands in the line any more, and nobody typed for minutes: now it may go.
    for (let letter = 0; letter < 11; letter += 1) window.send("\x7f");
    await window.see("Nothing typed yet.");
    expect((await open("--display", ":1")).out).toContain("open already on display :2");
    minutes(9);
    expect((await open("--display", ":1")).out).toContain("The AgenC screen is open on display :1.");
    await window.closed;
  });

  it("moves to the display the bot names, and the window on the other one goes", async () => {
    await open("--display", ":1");
    const first = await theWindow();
    await open("--display", ":2");
    await first.closed;
    expect((await theWindow()).display).toBe(":2");
  });
});

describe("a note that cannot be written, as on a full disk", () => {
  it("is left out: the page goes on, and the turn is where somebody types", () => {
    const home = new Home(botPaths(mkdtempSync(join(tmpdir(), "ag-full-"))));
    home.prepare();
    const windows = new Windows(home);
    const [first, second] = [windows.enter("w-000000000001", 84, 24), windows.enter("w-000000000002", 84, 24)];
    const folder = join(home.paths.run, "owner");
    try {
      first.touched(1_000_000);
      expect(second.standing()).toBe("here");
      chmodSync(folder, 0o500);
      expect(() => { second.touched(1_010_000); second.resized(84, 30); second.entry(true); second.entry(false); }).not.toThrow();
      expect(second.standing()).toBe("here");
      // There is room again, and the person went back to the first window.
      chmodSync(folder, 0o700);
      first.rest();
      first.touched(1_020_000);
      windows.enter("w-000000000003", 84, 24).touched(1_030_000);
      expect([first.standing(), second.standing()]).toEqual(["elsewhere", "elsewhere"]);
    } finally {
      chmodSync(folder, 0o700);
      rmSync(home.paths.home, { recursive: true, force: true });
    }
  });
});

describe("without a display", () => {
  it("says what the owner can do instead", async () => {
    const { status, out } = await open();
    expect(status).toBe(1);
    expect(out).toBe(`This computer has no display for the AgenC screen. Tell the person in this chat: open Computer in the Grok app, press Take Control, open a terminal there and type: ${COMMAND} owner`);
  });
  it("says so when there is no terminal program", async () => {
    room.display(1);
    computer.env.PATH = join(base, "nothing");
    expect(await open()).toEqual({ status: 1, out: "The AgenC screen needs a terminal program, and this computer has none." });
  });
});

describe("in a terminal", () => {
  it("shows no page in a bot's own shell, and opens a window where the owner is", async () => {
    room.display(1);
    const shell = computer.person([]);
    await shell.closed;
    expect(shell.prose).toContain("The AgenC screen is open on display :1.");
    expect(shell.prose).not.toContain("Set up the wallet");
    await theWindow();
  });
  it("leaves a text when it ends that nobody takes for a page, with the way to open it again", async () => {
    const person = computer.person(["--here"]);
    await person.see("Set up the wallet for your bot");
    person.send("\x03");
    expect(await person.closed).toBe(0);
    expect(person.glass.title).toMatch(/^AgenC \d{4} - closed$/);
    expect(person.prose).toContain("The AgenC screen is closed. You closed it. The program in this window has ended. Nothing that is typed here is read by AgenC. " +
      `To open the screen again, ask your bot, or type in a terminal: ${COMMAND} owner`);
    expect(person.prose).not.toContain("Set up the wallet");
  });
  it("answers a word it does not know with what it knows", async () => {
    expect(await computer.run("owner", "--unlock")).toMatchObject({ status: 2, out: expect.stringContaining("agenc-market owner --open --display :2") });
    expect((await open("--display", "everywhere")).status).toBe(2);
    expect((await computer.run("owner", "--help")).status).toBe(0);
  });
});

describe("a look at a display", () => {
  it("tells its size, its window manager and its windows, and needs the cookie where one is asked for", async () => {
    room.display(1, { size: [1024, 768], manager: "Mutter", others: ["Größe"] });
    room.display(3, { cookie: "00112233445566778899aabbccddeeff" });
    room.display(4, { silent: true });
    room.display(5, { manager: null });
    const looks = await lookAround(room.env.AGENC_MARKET_X11!);
    expect(looks).toEqual([
      { display: ":1", size: { width: 1024, height: 768 }, manager: "Mutter", windows: ["Größe"] },
      { display: ":3", size: null, manager: null, windows: [] },
      { display: ":4", size: null, manager: null, windows: [] },
      { display: ":5", size: { width: 1280, height: 800 }, manager: null, windows: [] },
    ]);
    const part = (text: string | Buffer) => { const bytes = Buffer.from(text as string); const length = Buffer.alloc(2); length.writeUInt16BE(bytes.length); return Buffer.concat([length, bytes]); };
    const entry = (number: string, cookie: string) => Buffer.concat([Buffer.from([1, 0]), part("host"), part(number), part("MIT-MAGIC-COOKIE-1"), part(Buffer.from(cookie, "hex"))]);
    const file = join(room.folder, "Xauthority");
    writeFileSync(file, Buffer.concat([entry("1", "ff"), entry("3", "00112233445566778899aabbccddeeff")]));
    expect(cookieFor(":3", file)?.toString("hex")).toBe("00112233445566778899aabbccddeeff");
    expect(cookieFor(":9", file)).toBeNull();
    writeFileSync(file, Buffer.from([1, 0, 0]));
    expect(cookieFor(":3", file)).toBeNull();
  });
  it("does not say which one the owner sees: only one display, or the one the owner typed on, is taken without asking", () => {
    const look = (display: string, manager: string | null) => ({ display, manager, size: { width: 1, height: 1 }, windows: [] });
    expect(pickDisplay([look(":1", null), look(":2", "Xfwm4")], null)).toBeNull();
    expect(pickDisplay([look(":1", "Xfwm4"), look(":2", "Xfwm4")], null)).toBeNull();
    expect(pickDisplay([look(":1", "Xfwm4"), look(":2", "Xfwm4")], ":1")).toBe(":1");
    expect(pickDisplay([look(":1", "Xfwm4"), look(":2", "Xfwm4")], ":3")).toBeNull();
    expect(pickDisplay([look(":1", null)], null)).toBe(":1");
  });
});

describe("what the bot is told", () => {
  it("never holds an address or a word that decides something", () => {
    const displays = [{ display: ":1", size: { width: 1, height: 1 }, manager: "Xfwm4", windows: ["cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN"] }];
    const at = { display: ":1", digits: digitsOf("w-0123456789ab") };
    for (const opening of [{ kind: "opened", ...at, other: null }, { kind: "opened", ...at, other: ":2" }, { kind: "in-use", ...at }] as const) {
      const words = openingWords(opening);
      expect(words).toMatch(/AgenC \d{4}/);
      expect(words).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
    }
    // A window can have any title. It is cut before it can hold a whole address.
    expect(openingWords({ kind: "choose", displays })).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
  });
});
