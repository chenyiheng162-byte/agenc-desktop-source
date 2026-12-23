/** What waits for the owner. One file, written whole at every change. */
import { randomBytes } from "node:crypto";
import { BotFailure, type Ask, type AskBook, type AskEnd, type AskInput, type AskState } from "../contract.js";
import { inChat, plain } from "../words.js";
import { readWhole, writeWhole } from "./lines.js";

const DAY = 86_400_000;
/**
 * So long the same is not asked again after a no. In the chat the person's next word can be a yes, and what comes then is a
 * question again. Sooner than this no person asked for it, the model only repeats itself.
 */
export const noHolds = () => inChat() ? 15_000 : DAY;
export const MAX_OPEN = 20;
const KEEP_CLOSED = 200;

export interface AskFile extends AskBook {
  /** Any change of a row, written before it returns. */
  patch(id: string, change: Partial<Pick<Ask, "state" | "quoteId" | "fingerprint" | "outcome" | "next" | "until" | "instead">>): Ask;
  /** Ends the open ones whose time is over. */
  expire(): Ask[];
}

export function openAsks(file: string, onChange: (ask: Ask) => void = () => {}, now: () => number = Date.now): AskFile {
  let asks = readWhole<{ v: 1; asks: Ask[] }>(file)?.asks ?? [];
  const save = () => {
    const open = asks.filter(ask => ask.state === "open" || ask.state === "unknown" || ask.state === "approved");
    const closed = asks.filter(ask => !open.includes(ask)).slice(-KEEP_CLOSED);
    asks = asks.filter(ask => open.includes(ask) || closed.includes(ask));
    writeWhole(file, JSON.stringify({ v: 1, asks }) + "\n");
  };
  const patch: AskFile["patch"] = (id, change) => {
    const at = asks.findIndex(ask => ask.id === id);
    if (at < 0) throw new BotFailure("gone", "That request is gone.");
    const old = asks[at]!;
    const next = { ...old, ...change, ...(change.state && change.state !== old.state && { decidedAt: now() }) };
    asks[at] = next;
    save();
    if (next.state !== old.state) onChange(next);
    return next;
  };
  return {
    patch,
    open<D>(input: AskInput<D>): Ask<D> {
      const same = asks.filter(ask => ask.kind === input.kind && ask.subject === input.subject);
      const open = asks.filter(ask => (input.replaces || ask.kind === input.kind) && ask.subject === input.subject &&
        (ask.state === "open" || ask.state === "approved" || ask.state === "unknown"));
      const replace = (left: Ask[], title: string) => left.map(ask => Object.assign(ask, { state: "replaced", outcome: `Another request took its place: ${title}. Nothing was sent.` }));
      if (!input.replaces) { if (open[0]) return open[0] as Ask<D>; }
      else {
        if (open.some(ask => ask.state !== "open")) throw new BotFailure("busy", "This was decided just now. That is being carried out. Look again in a minute.", "later");
        const there = open.filter(ask => ask.kind === input.kind && ask.fingerprint === (input.fingerprint ?? null)).at(-1);
        if (there) {
          const ended = replace(open.filter(ask => ask !== there), there.title);
          if (ended.length > 0) { save(); ended.forEach(onChange); }
          return there as Ask<D>;
        }
      }
      const refused = same.find(ask => ask.state === "declined" && (ask.decidedAt ?? ask.openedAt) > now() - noHolds() &&
        (input.fingerprint === undefined || ask.fingerprint === null || ask.fingerprint === input.fingerprint));
      if (refused) throw new BotFailure("declined", inChat() ? "The person said no to this a moment ago. Ask again only when they want it after all." : "The person in this chat said no to this. Ask again only when something about it changed.");
      if (asks.filter(ask => ask.state === "open" && !(input.replaces && open.includes(ask))).length >= MAX_OPEN)
        throw new BotFailure("busy", "Too many requests wait for the person. Wait until some are answered.", "later");
      const at = now();
      const ask: Ask<D> = {
        id: "ask-" + randomBytes(5).toString("hex"), kind: input.kind, subject: input.subject,
        title: plain(input.title, 60).replace(/\s+/g, " "), reason: plain(input.reason, 300), by: input.by, openedAt: at,
        until: Math.min(input.until ?? at + DAY, at + 31 * DAY), state: "open", quoteId: null,
        fingerprint: input.fingerprint ?? null, outcome: null, data: input.data,
      };
      const ended = input.replaces ? replace(open, ask.title) : [];
      asks.push(ask as Ask);
      save();
      ended.forEach(onChange);
      onChange(ask as Ask);
      return ask;
    },
    get: id => asks.find(ask => ask.id === id) ?? null,
    find: (kind, subject) => asks.filter(ask => ask.kind === kind && ask.subject === subject).at(-1) ?? null,
    list(state?: AskState) {
      const rows = asks.filter(ask => state === undefined || ask.state === state);
      return rows.sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || a.openedAt - b.openedAt);
    },
    close(id: string, end: AskEnd) {
      const ask = asks.find(row => row.id === id);
      if (ask && (ask.state === "open" || ask.state === "unknown" || ask.state === "approved")) patch(id, { state: end.state, outcome: end.outcome, next: end.next });
    },
    expire() {
      return asks.filter(ask => ask.state === "open" && ask.until <= now())
        .map(ask => patch(ask.id, { state: "expired", outcome: ask.kind === "pay" ? "Nobody answered in time. The delivery is paid by itself now."
          : "Nobody answered in time. Nothing was sent." }));
    },
  };
}
