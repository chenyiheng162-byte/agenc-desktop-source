/**
 * The computer can stop at any moment. Every change of a file is one place to stop: the installer ends there, and what the
 * person or the bot does next has to work. The files are genuine, the background part is a stand-in that survives.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { archiveOf, invented, releasePage } from "./package.fixture.js";
import { placesIn, type Places } from "./places.js";
import { archiveName } from "./release.js";
import { finish, install, remove, update, type Setup } from "./setup.js";
import { damage, installedVersions, inUse } from "./versions.js";

/** How many more changes happen before the computer stops. After that nothing changes any more. */
const power = vi.hoisted(() => ({ left: Infinity, stopped: false }));
vi.mock("node:fs", async original => {
  const real = await original<typeof import("node:fs")>();
  const until = <A extends unknown[], R>(change: (...args: A) => R, half?: (...args: A) => void) => (...args: A): R => {
    if (power.left <= 0) {
      if (!power.stopped) half?.(...args);
      power.stopped = true;
      throw new Error("The computer stopped.");
    }
    power.left -= 1;
    return change(...args);
  };
  const halfRemoved = (path: import("node:fs").PathLike) => {
    if (!real.lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
    const names = real.readdirSync(path);
    for (const name of names.slice(0, Math.ceil(names.length / 2))) real.rmSync(join(String(path), name), { recursive: true });
  };
  const changed = {
    renameSync: until(real.renameSync), symlinkSync: until(real.symlinkSync), rmdirSync: until(real.rmdirSync),
    mkdirSync: until(real.mkdirSync), rmSync: until(real.rmSync, halfRemoved),
    writeFileSync: until(real.writeFileSync, file => { real.writeFileSync(file, ""); }),
  };
  return { ...real, ...changed, default: { ...real, ...changed } };
});

let root: string, home: string, places: Places, page: ReturnType<typeof releasePage>;
beforeEach(async () => {
  power.left = Infinity;
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "agenc-cut-")));
  page = releasePage();
  await page.listen();
  for (const version of ["0.1.38", "0.1.39", "0.1.40"]) page.publish(version, archiveOf(version, root));
});
afterEach(async () => { power.left = Infinity; await page.close(); fs.rmSync(root, { recursive: true, force: true }); });

/** Runs the version `current` points at, also after the installer's process is gone. */
function world() {
  let version: string | null = null;
  const powered = () => {
    if (power.left > 0) return;
    power.stopped = true;
    throw new Error("The computer stopped.");
  };
  const setup: Setup = {
    places, feed: page.feed, node: process.execPath, tryParts: async () => [], hasWallet: () => false, keepsPassphrase: () => false, tell() {},
    background: {
      async running() { return version !== null; },
      async open() { return null; },
      async stop() { powered(); version = null; },
      async start() { powered(); version ??= inUse(places).current; },
    },
  };
  return { setup, runs: () => version, sleep() { version = null; }, run(name: string | null) { version = name; } };
}
async function installed(setup: Setup, version: string) {
  const archive = page.files.get(`download/v${version}/${archiveName(version)}`)!;
  const work = join(places.programs, `.download.${Math.random()}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    fs.writeFileSync(join(work, "archive"), archive);
    invented(join(work, "agenc-market"), version);
    const limit = power.left;
    power.left = cut ?? limit;
    return await install(setup, work, createHash("sha256").update(archive).digest("hex"));
  } finally { power.left = Infinity; fs.rmSync(work, { recursive: true, force: true }); }
}
let cut: number | undefined;

/** Try `change` with a stop at each of its places, one after the other, until it gets through. */
async function everywhere(before: (w: ReturnType<typeof world>) => Promise<void>, change: (w: ReturnType<typeof world>) => Promise<unknown>,
  after: (w: ReturnType<typeof world>, place: number) => Promise<void>): Promise<number> {
  for (let place = 0; ; place += 1) {
    home = join(root, `home ${place}`);
    fs.mkdirSync(home);
    places = placesIn(home, undefined);
    const w = world();
    cut = undefined;
    await before(w);
    power.stopped = false;
    cut = power.left = place;
    const done = await change(w).then(() => true, error => { if (!power.stopped) throw error; return false; });
    power.left = Infinity;
    cut = undefined;
    if (done && !power.stopped) return place;
    await after(w, place);
  }
}
const whole = (version: string) => {
  expect(inUse(places).current).toBe(version);
  expect(damage(places, version)).toBeNull();
  expect(fs.realpathSync(places.command)).toBe(join(places.programs, version, "agenc-market"));
};

it("a first install that was cut off works when it is run again", async () => {
  const places = await everywhere(async () => {}, w => installed(w.setup, "0.1.39"), async w => {
    expect((await installed(w.setup, "0.1.39")).ok).toBe(true);
    whole("0.1.39");
  });
  expect(places).toBeGreaterThan(8);
});

it("an update that was cut off leaves a whole version, and the next start of the background part settles it", async () => {
  const seen = new Set<string>();
  const count = await everywhere(async w => {
    await installed(w.setup, "0.1.38");
    page.publish("0.1.39", archiveOf("0.1.39", root));
    expect((await update(w.setup)).ok).toBe(true);
    page.publish("0.1.40", archiveOf("0.1.40", root));
    w.run("0.1.39");
  }, w => update(w.setup), async (w, place) => {
    // The command is whole at every moment.
    const { current } = inUse(places);
    expect(["0.1.39", "0.1.40"], `place ${place}`).toContain(current);
    whole(current!);
    // Every second time the computer slept long enough to lose the background part as well.
    if (place % 2) w.sleep();
    const ran = w.runs() !== null;
    expect(await finish(w.setup)).toBe(true);
    seen.add(inUse(places).current!);
    whole(inUse(places).current!);
    if (ran) expect(w.runs(), `place ${place}`).toBe(inUse(places).current);
    expect(installedVersions(places)).toContain("0.1.39");
    await w.setup.background.start();
    const { ok, lines } = await update(w.setup);
    expect(ok, lines.join(" ")).toBe(true);
    whole("0.1.40");
    expect(w.runs()).toBe("0.1.40");
    expect(inUse(places).previous).toBe("0.1.39");
  });
  expect(count).toBeGreaterThan(15);
  expect([...seen].sort()).toEqual(["0.1.39", "0.1.40"]);
}, 60_000);

it("a removal that was cut off can be run again, or the installer brings everything back", async () => {
  await everywhere(async w => {
    await installed(w.setup, "0.1.38");
    page.publish("0.1.39", archiveOf("0.1.39", root));
    await update(w.setup);
    w.run("0.1.39");
  }, w => remove(w.setup), async (w, place) => {
    const { current } = inUse(places);
    // What a chat does that is still open: it works on with a whole version, or there is none any more.
    if (current !== null) {
      expect(await finish(w.setup), `place ${place}`).toBe(true);
      whole("0.1.39");
      expect(w.runs()).toBe("0.1.39");
    }
    if (place % 2) {
      expect((await installed(w.setup, "0.1.39")).ok).toBe(true);
      whole("0.1.39");
    }
    expect((await remove(w.setup)).ok).toBe(true);
    expect(fs.existsSync(places.programs), `place ${place}`).toBe(false);
    expect(fs.lstatSync(places.command, { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.existsSync(dirname(places.command))).toBe(true);
  });
}, 60_000);
