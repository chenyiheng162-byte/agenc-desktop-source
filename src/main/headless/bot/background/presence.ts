/** Who waits for work now. The program the wallet service asks before it takes an order reads the same file. */
import { writeWhole } from "../store/lines.js";
import { TOOL_MS, type Presence } from "../contract.js";

export const WAIT_MS = 90_000;

export function openPresence(file: string, now: () => number): Presence & { close(): void } {
  const until = new Map<string, number>();
  const open = new Set<{ at: number }>();
  let last: number | null = null;
  let written = 0;
  // No call is open for longer than this. One that seems to be was left behind when the computer fell asleep.
  const endOf = (call: { at: number }) => Math.min(now(), call.at + TOOL_MS);
  const save = () => {
    const last = Math.max(0, ...until.values());
    // Not at every call: only when it would run out, or when nobody waits any more.
    if (last !== 0 && last - written < WAIT_MS / 3) return;
    written = last;
    writeWhole(file, JSON.stringify({ until: last }) + "\n");
  };
  const waiting = () => {
    for (const [session, end] of until) if (end <= now()) until.delete(session);
    return [...until.keys()];
  };
  save();
  return {
    waiting,
    wait(session) { until.set(session, now() + WAIT_MS); save(); },
    leave(session) { if (until.delete(session) && !waiting().length) save(); },
    here() {
      const call = { at: now() };
      open.add(call);
      return () => { if (open.delete(call)) last = Math.max(last ?? 0, endOf(call)); };
    },
    seen: () => open.size ? Math.max(last ?? 0, ...[...open].map(endOf)) : last,
    close() { until.clear(); save(); },
  };
}
