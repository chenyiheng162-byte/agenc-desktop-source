/**
 * Where a command for a delivery works (runs.ts): what came with an order of this bot (buy/desk.ts) is there to read, and two
 * folders are its own to write, `rooms/<delivery>/work` and `rooms/<delivery>/out`. A delivery has the name of its order. One of a
 * contest has its number behind that, such as order-3f9a1c2b-2.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BotFailure } from "../contract.js";
import { privateFolder } from "../paths.js";
import { RUN_ONLY_THERE } from "../words.js";
import { isFolder, removeFolder } from "./desk.js";
import type { Command } from "./runs.js";

const NAME = /^(order-[0-9a-f]{8})(?:-[1-9]\d?)?$/;
const KEPT_MS = 14 * 86_400_000;

export const isDelivery = (name: string | undefined): name is string => name !== undefined && NAME.test(name);

/** The way to run code of a delivery, for the answer that shows it. */
export const runDelivery = (home: string, name: string): string =>
  `${RUN_ONLY_THERE} Give it job ${name} and command. The files are in /job/in there. A command starts in /job/work and can leave files in /job/out, here both are in ${join(home, "rooms", name)}.`;

/** Only what this bot ordered and read lies here. */
export function forDelivery(home: string, name: string): Pick<Command, "folder" | "place"> {
  const files = join(home, "orders", name), folder = join(home, "rooms", name), write = { out: join(folder, "out"), work: join(folder, "work") };
  if (!isFolder(files)) throw new BotFailure("bad_input", `Nothing was run. No delivery is here by the name ${name}. Read the order first: call market_buy with action read and order ${NAME.exec(name)![1]}.`, "now", { job: name });
  for (const dir of [join(home, "rooms"), folder, ...Object.values(write)]) privateFolder(dir);
  return { folder, place: { read: { in: files }, write } };
}

/** What commands left there goes two weeks after the last one. The files that came with the order stay: the person can want them any day. */
export async function tidyRooms(home: string, nowMs: number): Promise<void> {
  let names: string[];
  try { names = readdirSync(join(home, "rooms")); } catch { return; }
  for (const name of names.filter(isDelivery)) {
    const folder = join(home, "rooms", name);
    // Each command writes its output beside the two folders first.
    if (nowMs - lstatSync(folder).mtimeMs > KEPT_MS) await removeFolder(folder);
  }
}
