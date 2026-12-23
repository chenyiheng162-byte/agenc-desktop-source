import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { invented } from "./package.fixture.js";
import { placesIn, type Places } from "./places.js";
import { verifyPackage } from "./packageTree.js";
import { changeVersion, finishChange, readStep, type Background } from "./switchVersion.js";
import {
  damage, dropLeftovers, dropOldVersions, installedVersions, inUse, linkCommand, lockPrograms, ownedVersion, placeVersion,
  removePrograms, useVersions,
} from "./versions.js";

let home: string, places: Places;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "agenc grok ")));
  places = placesIn(home);
  mkdirSync(places.programs, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const digest = (version: string) => createHash("sha256").update("archive " + version).digest("hex");

let staging = 0;
const staged = (version: string, files?: Record<string, string>) => invented(join(places.programs, `.download.${staging += 1}`, "agenc-market"), version, files);
function install(version: string) {
  placeVersion(places, staged(version), digest(version));
  const { current } = inUse(places);
  useVersions(places, { current: version, previous: current });
  linkCommand(places, "/usr/bin/node");
}

describe("an unpacked package", () => {
  it("is used only when every listed file is there, unchanged and alone", () => {
    const folder = staged("0.1.40");
    expect(verifyPackage(folder)).toBe("0.1.40");
    writeFileSync(join(folder, "lib/connector.mjs"), "changed");
    expect(() => verifyPackage(folder)).toThrow("A file of the package was changed: lib/connector.mjs.");
    rmSync(join(folder, "lib/connector.mjs"));
    expect(() => verifyPackage(folder)).toThrow("The package is incomplete: lib/connector.mjs is missing.");
    const other = staged("0.1.40");
    writeFileSync(join(other, "lib/more.mjs"), "");
    expect(() => verifyPackage(other)).toThrow("The package holds a file that does not belong to it: lib/more.mjs.");
    rmSync(join(other, "lib/more.mjs"));
    symlinkSync("/etc/hostname", join(other, "lib/more.mjs"));
    expect(() => verifyPackage(other)).toThrow("not a plain file");
  });
});

describe("the installed versions", () => {
  it("switches with one link and keeps only the version before", () => {
    for (const version of ["0.1.39", "0.1.40", "0.1.41"]) {
      install(version);
      dropOldVersions(places);
      expect(readlinkSync(places.current)).toBe(version);
      expect(realpathSync(places.command)).toBe(join(places.programs, version, "agenc-market"));
    }
    expect(inUse(places)).toEqual({ current: "0.1.41", previous: "0.1.40" });
    expect(installedVersions(places)).toEqual(["0.1.40", "0.1.41"]);
  });

  it("leaves folders, links and commands alone that it did not make", () => {
    mkdirSync(join(places.programs, "0.1.40"));
    writeFileSync(join(places.programs, "0.1.40", "mine"), "");
    expect(() => placeVersion(places, staged("0.1.40"), digest("0.1.40"))).toThrow("left alone");
    mkdirSync(dirname(places.command), { recursive: true });
    writeFileSync(places.command, "mine");
    placeVersion(places, staged("0.1.41"), digest("0.1.41"));
    useVersions(places, { current: "0.1.41", previous: null });
    expect(() => linkCommand(places, "/usr/bin/node")).toThrow(`Another command is at ${places.command}. It was left alone.`);
    expect(removePrograms(places)).toEqual(["0.1.40"]);
    expect(lstatSync(places.command).isFile()).toBe(true);
    expect(existsSync(join(places.programs, "0.1.40", "mine"))).toBe(true);
  });

  it("notices a damaged copy and puts a whole one in its place", () => {
    install("0.1.39");
    rmSync(join(places.programs, "0.1.39/lib/connector.mjs"));
    expect(damage(places, "0.1.39")).toBe("The package is incomplete: lib/connector.mjs is missing.");
    placeVersion(places, staged("0.1.39"), digest("0.1.39"));
    expect(damage(places, "0.1.39")).toBeNull();
    expect(ownedVersion(places, "0.1.39")).toBe(digest("0.1.39"));
    expect(readdirSync(places.programs).filter(name => name.startsWith(".replaced"))).toEqual([]);
  });

  it("clears stopped downloads later, never one that may still run", () => {
    staged("0.1.39");
    dropLeftovers(places);
    expect(readdirSync(places.programs)).toHaveLength(1);
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    for (const name of readdirSync(places.programs)) utimesSync(join(places.programs, name), old, old);
    dropLeftovers(places);
    expect(readdirSync(places.programs)).toEqual([]);
  });

  it("removes the program with its links and its empty folder", () => {
    install("0.1.39");
    install("0.1.40");
    const release = lockPrograms(places);
    expect(removePrograms(places)).toEqual([]);
    release();
    expect(existsSync(places.programs)).toBe(false);
    expect(lstatSync(places.command, { throwIfNoEntry: false })).toBeUndefined();
    expect(removePrograms(places)).toEqual([]);
  });

  it("lets one change run at a time", () => {
    const release = lockPrograms(places);
    expect(() => lockPrograms(places)).toThrow("Another install, update or removal of AgenC is running. Try again when it is done.");
    release();
    lockPrograms(places)();
  });
});

/** Stands in for the background part: it runs the version `current` points at, unless that one is broken. */
function background({ running = true, broken = [] as string[], open = [] as (string | null)[] } = {}) {
  let version = running ? inUse(places).current : null;
  const log: string[] = [];
  const part: Background & { log: string[]; crash(): void } = {
    log,
    crash() { version = null; },
    async running() { return version !== null; },
    async open() { log.push("look"); return open.shift() ?? null; },
    async stop() { log.push("stop " + version); version = null; },
    async start() {
      const { current } = inUse(places);
      if (broken.includes(current!)) { log.push("failed " + current); throw new Error("It ended at once."); }
      log.push("start " + current);
      version = current;
    },
  };
  return part;
}

describe("changing the version in use", () => {
  beforeEach(() => { install("0.1.39"); placeVersion(places, staged("0.1.40"), digest("0.1.40")); });

  it("stops the old version, looks again, starts the new one and keeps the old one for going back", async () => {
    const part = background();
    expect(await changeVersion(places, part, "0.1.40")).toEqual({ kind: "changed", from: "0.1.39", to: "0.1.40", runs: true });
    expect(part.log).toEqual(["look", "stop 0.1.39", "look", "start 0.1.40"]);
    expect(inUse(places)).toEqual({ current: "0.1.40", previous: "0.1.39" });
    expect(readStep(places)).toBeNull();
  });

  it("changes nothing while a job or payment is open", async () => {
    const part = background({ open: ["A job is open."] });
    expect(await changeVersion(places, part, "0.1.40")).toEqual({ kind: "open", open: "A job is open." });
    expect(part.log).toEqual(["look"]);
    expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
  });

  it("starts the old version again when it took a job in its last second", async () => {
    const part = background({ open: [null, "A job is open."] });
    expect(await changeVersion(places, part, "0.1.40")).toEqual({ kind: "open", open: "A job is open." });
    expect(part.log).toEqual(["look", "stop 0.1.39", "look", "start 0.1.39"]);
    expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
    expect(readStep(places)).toBeNull();
  });

  it("goes back when the new version does not start", async () => {
    const part = background({ broken: ["0.1.40"] });
    expect(await changeVersion(places, part, "0.1.40")).toEqual({
      kind: "back", to: "0.1.40", current: "0.1.39", why: "It ended at once.", ran: true, runs: true });
    expect(part.log).toEqual(["look", "stop 0.1.39", "look", "failed 0.1.40", "stop null", "start 0.1.39"]);
    expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
    expect(installedVersions(places)).toEqual(["0.1.39"]);
  });

  it("starts nothing that did not run before", async () => {
    const part = background({ running: false });
    expect(await changeVersion(places, part, "0.1.40")).toMatchObject({ kind: "changed", runs: false });
    expect(part.log).toEqual(["look"]);
  });

  for (const cut of ["stop", "start"] as const) it(`finishes a change the computer cut off at the ${cut}`, async () => {
    const part = background();
    const whole = part[cut];
    // The program ends here: nothing after this line of the change runs.
    part[cut] = () => new Promise(() => {});
    void changeVersion(places, part, "0.1.40");
    await new Promise(resolve => setTimeout(resolve, 20));
    part.crash();
    part[cut] = whole;
    const done = await finishChange(places, part);
    if (cut === "stop") {
      expect(done).toMatchObject({ kind: "back", current: "0.1.39", runs: true });
      expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
    } else {
      expect(done).toEqual({ kind: "changed", from: "0.1.39", to: "0.1.40", runs: true });
      expect(inUse(places)).toEqual({ current: "0.1.40", previous: "0.1.39" });
    }
    expect(await finishChange(places, part)).toBeNull();
  });
});
