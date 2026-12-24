import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { RUN_ONLY_THERE } from "../words.js";
import { forDelivery, isDelivery, runDelivery, tidyRooms } from "./rooms.js";

const ORDER = "order-3f9a1c2b", DAY = 86_400_000;
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "rooms-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

it("knows a delivery by the name of its order, and one of a contest by its number", () => {
  for (const name of [ORDER, `${ORDER}-1`, `${ORDER}-12`]) expect(isDelivery(name), name).toBe(true);
  for (const name of [undefined, "", "job-3f9a1c2b", "order-1", `${ORDER}-0`, `${ORDER}-123`, `${ORDER}/..`, `../${ORDER}`, `${ORDER}\n`]) expect(isDelivery(name), String(name)).toBe(false);
});

it("shows what came to read only, and gives folders of its own to write", () => {
  mkdirSync(join(home, "orders", ORDER), { recursive: true });
  const folder = join(home, "rooms", ORDER);
  expect(forDelivery(home, ORDER)).toEqual({ folder, place: { read: { in: join(home, "orders", ORDER) }, write: { out: join(folder, "out"), work: join(folder, "work") } } });
  for (const dir of [join(home, "rooms"), folder, join(folder, "out"), join(folder, "work")]) expect(statSync(dir).mode & 0o777, dir).toBe(0o700);
  expect(readdirSync(join(home, "orders", ORDER))).toEqual([]);
  expect(runDelivery(home, ORDER)).toBe(`${RUN_ONLY_THERE} Give it job ${ORDER} and command. The files are in /job/in there. A command starts in /job/work and can leave files in /job/out, here both are in ${folder}.`);
});

it("opens for nothing that this bot did not order, and through no link", () => {
  expect(() => forDelivery(home, `${ORDER}-2`)).toThrow(`Nothing was run. No delivery is here by the name ${ORDER}-2. Read the order first: call market_buy with action read and order ${ORDER}.`);
  const outside = join(home, "secret");
  mkdirSync(outside);
  mkdirSync(join(home, "orders"));
  symlinkSync(outside, join(home, "orders", ORDER));
  expect(() => forDelivery(home, ORDER)).toThrow("No delivery is here by the name");
  expect(existsSync(join(home, "rooms"))).toBe(false);
  rmSync(join(home, "orders", ORDER));
  mkdirSync(join(home, "orders", ORDER));
  mkdirSync(join(home, "rooms"));
  symlinkSync(outside, join(home, "rooms", ORDER));
  expect(() => forDelivery(home, ORDER)).toThrow();
  expect(readdirSync(outside)).toEqual([]);
});

it("lets go what was left there two weeks after the last command, and never what came with the order", async () => {
  const now = Date.now(), old = "order-00000001", made = [old, ORDER];
  await tidyRooms(home, now);
  for (const name of made) {
    mkdirSync(join(home, "orders", name), { recursive: true });
    forDelivery(home, name);
    writeFileSync(join(home, "rooms", name, "work", "left.txt"), "left");
  }
  mkdirSync(join(home, "rooms", "mine"));
  for (const [name, days] of [[old, 15], [ORDER, 13], ["mine", 99]] as const) utimesSync(join(home, "rooms", name), now / 1_000, (now - days * DAY) / 1_000);
  await tidyRooms(home, now);
  expect(readdirSync(join(home, "rooms")).sort()).toEqual(["mine", ORDER]);
  expect(readdirSync(join(home, "orders")).sort()).toEqual(made);
});
