/** The other side: a connector, the owner's screen, the command line. */
import { existsSync, readFileSync } from "node:fs";
import { BotFailure, CONTRACT_VERSION, ERROR_WORDS, type Again, type BotClient, type BotPaths, type ClientRole, type ErrorWord } from "../contract.js";
import { assertOwnSockets } from "../paths.js";
import { openMailbox, openSocket, SOCKETS_REFUSED, socketLink, type Link } from "./link.js";

/** The background part writes this every few seconds. */
export interface Alive { pid: number; at: number; version: string }

export function readAlive(paths: BotPaths, now = Date.now()): Alive | null {
  try {
    const alive = JSON.parse(readFileSync(paths.alive, "utf8")) as Alive;
    return Number.isSafeInteger(alive.pid) && Math.abs(now - alive.at) < 30_000 ? alive : null;
  } catch { return null; }
}

async function link(paths: BotPaths): Promise<Link | null> {
  assertOwnSockets(paths);
  try { return socketLink(await openSocket(paths.socket)); }
  catch (error) {
    const refused = SOCKETS_REFUSED.has((error as NodeJS.ErrnoException).code ?? "");
    // No socket there, but somebody is alive: it may not open one, or this program may not.
    return (refused || !existsSync(paths.socket)) && readAlive(paths) ? openMailbox(paths.box) : null;
  }
}

/** The background part ended while a call was with it, such as for an update or because another wallet took its place. */
export const STOPPED = "AgenC stopped in the middle of this. Ask for the status.";

function failure(e: unknown): BotFailure {
  const { error, message, again, data } = (e ?? {}) as { error?: ErrorWord; message?: string; again?: Again; data?: Record<string, unknown> };
  return new BotFailure(ERROR_WORDS.includes(error!) ? error! : "failed", message ?? "AgenC gave no reason.", again ?? "never", data);
}

/** Null when the background part does not run. */
export async function connectBot(paths: BotPaths, as: ClientRole, helloMs = 5_000): Promise<(BotClient & { readonly closed: Promise<void> }) | null> {
  const line = await link(paths);
  if (!line) return null;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  let over = false;
  let end!: () => void;
  const closed = new Promise<void>(resolve => { end = resolve; });
  line.onEnd(() => {
    over = true;
    // The step may have been sent before the end.
    for (const call of waiting.values()) call.reject(new BotFailure("unknown_outcome", STOPPED, "later"));
    waiting.clear();
    end();
  });
  const hello = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new BotFailure("starting", "AgenC is still starting.", "later")); line.end(); }, helloMs);
    void closed.then(() => { clearTimeout(timer); reject(new BotFailure("starting", "AgenC is still starting.", "later")); });
    line.onLine(text => {
      const message = JSON.parse(text) as { hello?: 1; ok: boolean; id: number; r?: unknown; e?: unknown };
      if (message.hello === 1) {
        clearTimeout(timer);
        return message.ok ? resolve() : reject(failure(message.e));
      }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.ok) call?.resolve(message.r); else call?.reject(failure(message.e));
    });
  });
  line.send(JSON.stringify({ hello: 1, as, v: CONTRACT_VERSION }));
  await hello;
  return {
    closed,
    close: () => line.end(),
    call(method, params, { signal, timeoutMs = 60_000 } = {}) {
      return new Promise<never>((resolve, reject) => {
        if (over) return reject(new BotFailure("starting", "AgenC is not running right now.", "later"));
        const id = ++next;
        const settle = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); waiting.delete(id); };
        const stop = () => { settle(); reject(new BotFailure("unknown_outcome", "Stopped waiting for the answer. Ask for the status before trying again.", "later")); };
        const timer = setTimeout(stop, timeoutMs);
        if (signal?.aborted) return stop();
        signal?.addEventListener("abort", stop, { once: true });
        waiting.set(id, {
          resolve: value => { settle(); resolve(value as never); },
          reject: error => { settle(); reject(error); },
        });
        line.send(JSON.stringify({ id, m: method, p: params }));
      });
    },
  };
}
