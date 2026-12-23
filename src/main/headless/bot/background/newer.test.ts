/** A person hears once that a newer AgenC is out. Nobody waits for that, and nothing but a signed release says it. */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_THE_CHAT, ON_THE_SCREEN } from "../connector.js";
import { releasePage } from "../package/package.fixture.js";
import { CHANNEL_FILE, type Feed } from "../package/release.js";
import { botPaths } from "../paths.js";
import { writeWhole } from "../store/lines.js";
import { openNotices } from "../store/notices.js";
import { COMMAND } from "../words.js";
import { watchReleases } from "./newer.js";
import { runProcess } from "./process.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, QUIET = 45_000;
const OUT = (version: string) => `AgenC ${version} is out. To get it, write "Update AgenC."`;
const ARCHIVE = Buffer.from("not looked at");

let root: string, file: string, page: ReturnType<typeof releasePage>;
const looks = () => page.asked.filter(path => path === `/latest/download/${CHANNEL_FILE}`).length;
beforeEach(async () => { root = mkdtempSync(join(tmpdir(), "agenc-newer-")); file = join(root, "release.json"); page = releasePage(); await page.listen(); });
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); await page.close(); rmSync(root, { recursive: true, force: true }); });

describe("a newer version", () => {
  let now: number, lines: string[], notices: ReturnType<typeof openNotices> | undefined, releases: ReturnType<typeof watchReleases>;
  beforeEach(() => { now = 1_800_000_000_000; lines = []; });
  afterEach(() => { notices?.close(); notices = undefined; });
  /** AgenC starts on this computer. */
  function start(version = "0.1.39", feed: Feed | null = page.feed) {
    notices?.close();
    notices = openNotices(join(root, "notices.jsonl"), [], () => now);
    releases = watchReleases({ feed, file, version, notices, now: () => now, log: line => lines.push(line), signal: new AbortController().signal });
  }
  /** So long this computer is awake. */
  async function awake(ms: number) { for (const until = now + ms; now < until;) { now += 5_000; await releases.beat(); } }
  /** What an answer that is written now says besides. */
  function said(): string[] { const some = notices!.pending(); notices!.shown(some.map(({ id }) => id)); return some.map(({ text }) => text); }

  it("is told once, also after a restart, and is looked for once a day", async () => {
    page.publish("0.1.40", ARCHIVE);
    start();
    await awake(QUIET - 5_000);
    expect(looks()).toBe(0);
    await awake(5_000);
    expect([looks(), releases.newer(), said(), said()]).toEqual([1, "0.1.40", [OUT("0.1.40")], []]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await awake(HOUR);
    start();
    await awake(HOUR);
    expect([looks(), releases.newer(), said()]).toEqual([1, "0.1.40", []]);
    // It slept for a day. What the message that woke it is about comes first.
    now += DAY;
    await releases.beat();
    await awake(QUIET - 5_000);
    expect(looks()).toBe(1);
    await awake(5_000);
    expect([looks(), said()]).toEqual([2, []]);
    page.publish("0.1.41", ARCHIVE);
    await awake(DAY);
    expect([looks(), releases.newer(), said()]).toEqual([3, "0.1.41", [OUT("0.1.41")]]);
    expect(lines).toEqual([]);
    // What the person writes then leads the bot to the command.
    for (const words of [IN_THE_CHAT, ON_THE_SCREEN]) expect(words).toContain(`When the person asks for it and you can run commands here: ${COMMAND} update gets the newest version`);
  });

  it("is nothing when it is the same or an older one", async () => {
    start();
    for (const [n, version] of ["0.1.39", "0.1.38", "0.1.39-preview.2"].entries()) {
      page.publish(version, ARCHIVE);
      await awake(DAY);
      expect([looks(), releases.newer(), said(), lines]).toEqual([n + 1, undefined, [], []]);
    }
  });

  it("is nothing without the signature of the release key, and is looked for again after an hour, also over a restart", async () => {
    page.publish("0.1.40", ARCHIVE, { key: generateKeyPairSync("ed25519").privateKey });
    start();
    await awake(QUIET);
    expect([looks(), releases.newer(), said(), lines]).toEqual([1, undefined, [], ["looking for a newer version: The release is not signed with the AgenC release key."]]);
    page.publish("0.1.40", ARCHIVE);
    start();
    await awake(HOUR - 5_000);
    expect(looks()).toBe(1);
    await awake(5_000);
    expect([looks(), said()]).toEqual([2, [OUT("0.1.40")]]);
  });

  it("is not said to somebody who has it, and of two only the newest", async () => {
    page.publish("0.1.40", ARCHIVE);
    start();
    await awake(QUIET);
    page.publish("0.1.41", ARCHIVE);
    await awake(DAY);
    expect(said()).toEqual([OUT("0.1.41")]);
    page.publish("0.1.42", ARCHIVE);
    await awake(DAY);
    expect(releases.newer()).toBe("0.1.42");
    start("0.1.42");
    expect([releases.newer(), said()]).toEqual([undefined, []]);
  });

  it("is never looked for in a private version", async () => {
    page.publish("0.1.40", ARCHIVE);
    start("0.1.39-preview.1", null);
    await awake(DAY);
    expect([looks(), releases.newer(), said(), existsSync(file)]).toEqual([0, undefined, [], false]);
    // A release was here before it, and nobody was told.
    start();
    await awake(QUIET);
    start("0.1.39-preview.1", null);
    expect([releases.newer(), said()]).toEqual([undefined, []]);
  });

  it("keeps nobody waiting when the page does not answer, and is given up after ten seconds", async () => {
    page.publish("0.1.40", ARCHIVE);
    page.respond(() => true);
    const limit = AbortSignal.timeout.bind(AbortSignal), times: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => { times.push(ms); return limit(ms / 20); });
    start();
    await awake(QUIET - 5_000);
    now += 5_000;
    const look = releases.beat();
    await vi.waitFor(() => expect(looks()).toBe(1));
    // Somebody writes. The look ends at once, and there is none before they have their answer.
    expect(await releases.during(async () => { await look; now += 5_000; await releases.beat(); return "the answer"; })).toBe("the answer");
    expect([looks(), lines, existsSync(file)]).toEqual([1, [], false]);
    await awake(5_000);
    expect([looks(), times, lines]).toEqual([2, [10_000, 10_000], ["looking for a newer version: The release page could not be read (no answer). Check the connection and try again."]]);
    page.respond(undefined);
    await awake(HOUR - 10_000);
    expect([looks(), said()]).toEqual([2, []]);
    await awake(10_000);
    expect([looks(), said()]).toEqual([3, [OUT("0.1.40")]]);
  });

  it("is looked for all the same with a damaged note or one from a wrong clock", async () => {
    page.publish("0.1.40", ARCHIVE);
    start();
    await awake(QUIET);
    expect(said()).toEqual([OUT("0.1.40")]);
    for (const [n, note] of ["{", JSON.stringify({ at: now + 400 * DAY, good: true }), JSON.stringify({ at: "x", good: true, newer: 7 })].entries()) {
      writeWhole(file, note);
      start();
      await awake(QUIET);
      expect([looks(), releases.newer(), said()], note).toEqual([n + 2, "0.1.40", []]);
    }
  });
});

it("is looked for by the program that runs, once it is awake for 45 seconds", async () => {
  page.publish("0.1.40", ARCHIVE);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const paths = botPaths(join(root, "home")), end = new AbortController();
  const ran = runProcess({ paths, network: "sandbox", version: "0.1.39", feed: page.feed, open: async () => { throw new Error("This test has no wallet service."); }, signal: end.signal });
  try {
    await vi.waitFor(() => expect(existsSync(paths.alive)).toBe(true));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(looks()).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.waitFor(() => expect(readFileSync(paths.notices, "utf8")).toContain(JSON.stringify(OUT("0.1.40"))));
  } finally { end.abort(); await ran; }
  expect(JSON.parse(readFileSync(join(paths.home, "state", "release.json"), "utf8"))).toMatchObject({ good: true, newer: "0.1.40" });
});
