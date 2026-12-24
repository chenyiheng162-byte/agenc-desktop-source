/** `agenc-market run`: the background part as a process. */
import { appendFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { BotConfig, BotModule, BotPaths } from "../contract.js";
import { serveChannel } from "../channel/server.js";
import { Home } from "../owner/home.js";
import type { Feed } from "../package/release.js";
import { prepareFolders } from "../paths.js";
import { takeLock } from "./lock.js";
import { openBackground } from "./run.js";
import { watchSleep } from "./sleep.js";
import type { OpenWallet } from "./wallet.js";

const LOG_BYTES = 1024 * 1024;
/** Without setup nothing needs this process. It is only there for an owner's screen that may come back. */
const IDLE_MS = 10 * 60_000;

function logTo(file: string): (line: string) => void {
  return line => {
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > LOG_BYTES) renameSync(file, file + ".1");
      appendFileSync(file, `${new Date().toISOString()} ${line.slice(0, 2_000)}\n`, { mode: 0o600 });
    } catch { /* a full disk must not stop the work */ }
  };
}

export async function runProcess({ paths, network, version, feed, open, enroll, modules, signal }: {
  paths: BotPaths; network: BotConfig["network"]; version: string; feed?: Feed | null | undefined; open: OpenWallet; enroll?: boolean; modules?: readonly BotModule[]; signal?: AbortSignal;
}): Promise<"ran" | "already"> {
  process.umask(0o077);
  prepareFolders(paths);
  const unlock = takeLock(paths.lock);
  if (!unlock) return "already";
  const log = logTo(paths.log);
  // Another wallet was on its way into this folder when the computer stopped. It arrives before anything is read. One whose
  // way had not begun is litter: whoever makes a wallet holds this lock.
  if (new Home(paths).recover() === "finished") prepareFolders(paths);
  let stopSleep = () => {};
  let beat: NodeJS.Timeout | undefined;
  const background = openBackground({ paths, network, version, feed, open, log, ...(enroll && { enroll }), ...(modules && { modules }) });
  try {
    let screens = 0, lastScreen = Date.now();
    const channel = await serveChannel(paths, (caller, method, params) => background.handle(caller, method, params), log);
    const alive = () => {
      // Whoever reads it in this moment finds the old one or the new one, never a half.
      try { writeFileSync(`${paths.alive}.new`, JSON.stringify({ pid: process.pid, at: Date.now(), version }), { mode: 0o600 }); renameSync(`${paths.alive}.new`, paths.alive); } catch { /* next time */ }
      const now = channel.count("owner");
      if (now !== screens) background.screens(screens = now);
      if (now) lastScreen = Date.now();
      void background.beat();
      if (!background.needed() && Date.now() - lastScreen > IDLE_MS) void background.stop();
    };
    alive();
    beat = setInterval(alive, 5_000);
    stopSleep = watchSleep(gap => void background.woke(gap));
    const stop = () => void background.stop();
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    signal?.addEventListener("abort", stop, { once: true });
    log(`running, version ${version}, process ${process.pid}`);
    await background.ended;
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    await channel.close();
    log("stopped");
    return "ran";
  } finally {
    clearInterval(beat);
    stopSleep();
    try { unlinkSync(paths.alive); } catch { /* it was not written */ }
    unlock();
  }
}
