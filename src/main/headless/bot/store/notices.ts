/**
 * Things said once in the chat. A notice is made from an event and goes out with the next answer of any connector. It
 * counts as said only when that connector reports that the answer was written. Until then it is offered again.
 */
import type { BotEvent, Notice, NoticeBook } from "../contract.js";
import { words } from "../money.js";
import { AS_IT_STANDS } from "../receipt.js";
import { quoted, withoutAddress } from "../words.js";
import { Lines } from "./lines.js";

type Row = Notice | { shown: string };
/** How long one conversation may hold a notice before another one gets it. */
const HOLD_MS = 60_000;

/** Payments are told from their event alone, so a crash between the two cannot lose the notice. `why`: what a payment was made for without a word of the person. */
export function noticeOf(event: BotEvent, why?: string | null): Omit<Notice, "at"> | null {
  if (event.type === "paid" || event.type === "spent") return { id: event.key, kind: event.type,
    text: [`Payment ${event.type === "paid" ? "received" : "sent"}: ${words(event.amount)} for ${quoted(event.title)}. It is final.${why ? ` ${why}` : ""}`, ...(event.receipt ? [event.receipt, AS_IT_STANDS] : [])].join("\n") };
  if (event.type === "limits" && event.state === "ended") return { id: event.key, kind: "limits_ended",
    // With a job in hand it comes together with that very job, or in the middle of it.
    text: event.working ? "Your limits allow nothing new after this job. It still goes on to its end. For more set new limits."
      : "Your limits are used up or over. Nothing new is started. For new jobs and orders set new limits." };
  return null;
}

export function openNotices(file: string, events: readonly BotEvent[] = [], now: () => number = Date.now): NoticeBook & { close(): void } {
  const { lines, rows } = Lines.open<Row>(file);
  const all = new Map<string, Notice>();
  const said = new Set<string>();
  const held = new Map<string, number>();
  for (const row of rows) if ("shown" in row) said.add(row.shown); else all.set(row.id, row);
  if (rows.length > 4_000) {
    const recent = [...all.values()].slice(-1_000);
    const keep = recent.concat([...all.values()].slice(0, -1_000).filter(n => !said.has(n.id) || n.kind === "paid" || n.kind === "spent"));
    lines.rewrite(keep.flatMap((n): Row[] => said.has(n.id) ? [n, { shown: n.id }] : [n]));
  }
  const add = (notice: Omit<Notice, "at">) => {
    if (all.has(notice.id)) return;
    const row = { ...notice, text: withoutAddress(notice.text), at: now() };
    lines.add(row);
    all.set(row.id, row);
  };
  for (const event of events) {
    const notice = noticeOf(event);
    if (notice) add(notice);
  }
  return {
    add,
    pending(limit = 3) {
      const free = [...all.values()].filter(n => !said.has(n.id) && (held.get(n.id) ?? 0) <= now()).slice(0, limit);
      for (const notice of free) held.set(notice.id, now() + HOLD_MS);
      return free;
    },
    unsaid: only => [...all.keys()].filter(id => !said.has(id) && (only === undefined || id === only)).length,
    shown(ids) {
      for (const id of ids) {
        if (!all.has(id) || said.has(id)) continue;
        lines.add({ shown: id });
        said.add(id);
        held.delete(id);
      }
    },
    drop(id) {
      if (!all.has(id) || said.has(id) || (held.get(id) ?? 0) > now()) return null;
      this.shown([id]);
      return all.get(id)!.text;
    },
    close: () => lines.close(),
  };
}
