/** What happened, once each. Written before the next step goes on, so that a restart knows it. */
import type { BotEvent, BotEventBody, EventStore } from "../contract.js";
import { Lines } from "./lines.js";

const KEEP = 2_000;
/** Payments stay for good: their keys are what keeps them from being told twice. And so does the one offer of a routine. */
const forGood = (event: BotEvent) => event.type === "paid" || event.type === "spent" || (event.type === "run" && ["notes_begun", "routine_offered"].includes(event.what));

export function openEvents(file: string, now: () => number = Date.now): EventStore & { close(): void; all(): readonly BotEvent[] } {
  const { lines, rows } = Lines.open<BotEvent>(file);
  let events = rows;
  if (events.length > KEEP * 2) {
    const from = events.length - KEEP;
    events = events.filter((event, index) => index >= from || forGood(event));
    lines.rewrite(events);
  }
  const known = new Map(events.map(event => [event.key, event]));
  let seq = events.at(-1)?.seq ?? 0;
  return {
    add(key: string, body: BotEventBody) {
      const old = known.get(key);
      if (old) return { event: old, fresh: false };
      const event = { seq: seq + 1, at: now(), key, ...body } as BotEvent;
      lines.add(event);
      seq = event.seq;
      events.push(event);
      known.set(key, event);
      return { event, fresh: true };
    },
    has: key => known.has(key),
    complete(key, facts) {
      const at = events.findIndex(event => event.key === key);
      if (at < 0) return;
      events[at] = { ...events[at]!, ...facts } as BotEvent;
      known.set(key, events[at]!);
      lines.rewrite(events);
    },
    since(after, limit = 200) {
      return events.filter(event => event.seq > after).slice(0, Math.min(Math.max(limit, 1), 1000));
    },
    last<T extends BotEvent["type"]>(type: T, limit = 20) {
      const found: Extract<BotEvent, { type: T }>[] = [];
      for (let i = events.length - 1; i >= 0 && found.length < limit; i--)
        if (events[i]!.type === type) found.push(events[i] as Extract<BotEvent, { type: T }>);
      return found;
    },
    all: () => events,
    close: () => lines.close(),
  };
}
