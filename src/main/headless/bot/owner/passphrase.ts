/** The pages that ask for a passphrase: twice for a new one, once for a known one. Typing is hidden and shows as a count. */
import type { Body, Ui } from "./pages.js";
import { MAX_PASSPHRASE, MIN_PASSPHRASE, PASSPHRASE_RULES, passphraseProblem, sameBytes } from "./secret.js";

/** Shows that the keys arrive. */
export function typed(length: number, note: string | null): string {
  if (note) return note;
  if (length === 0) return "Nothing typed yet. Your typing stays hidden.";
  return `${length} letter${length === 1 ? "" : "s"} typed.${length < MIN_PASSPHRASE ? ` It needs at least ${MIN_PASSPHRASE}.` : " Press Return when you are done."}`;
}

/** The rules alone, for somebody who read all of it once and has to see what went wrong. */
const SHORT_HELP: Body = [PASSPHRASE_RULES];

/** All the rules at once, before the first try. It has to fit above the line of typing in the smallest window. */
const HELP: Body = [
  "With it you say yes to payments. Nobody can look it up for you, AgenC cannot either.",
  "",
  `Take four or five words that have nothing to do with each other. ${PASSPHRASE_RULES}`,
  "",
  { text: "Keep it on paper or in your phone's password app. Never send it in the chat.", tone: "strong" },
];

/** One hidden entry. The caller clears the bytes. `stays` and `over`: see FieldPage. */
export const askPassphrase = (ui: Ui, title: string, body: Body | (() => Body), idleMs: number, { stays, over }: { stays?: () => boolean; over?: () => boolean } = {}): Promise<Buffer | null> =>
  ui.field({ title, body, label: "Passphrase", hidden: true, max: MAX_PASSPHRASE, idleMs, hint: typed, ...(stays && { stays }), ...(over && { over }) });

/** Two hidden entries that match, or null when the person goes back. The caller clears the bytes. */
export async function newPassphrase(ui: Ui, idleMs: number): Promise<Buffer | null> {
  let trouble: string | null = null;
  for (;;) {
    const first = await askPassphrase(ui, "Your passphrase, first time",
      trouble === null ? HELP : [{ text: trouble, tone: "alarm" }, "", ...SHORT_HELP], idleMs);
    if (first === null) return null;
    let kept = false;
    try {
      trouble = passphraseProblem(first);
      if (trouble !== null) continue;
      const second = await askPassphrase(ui, "Your passphrase, second time", [
        "Type the same passphrase again. Read it from your note, so that you know the note is right.",
        "",
        "Mind capital letters: a phone likes to start with one.",
      ], idleMs);
      if (second === null) {
        trouble = null;
        continue;
      }
      try {
        kept = sameBytes(first, second);
      } finally {
        second.fill(0);
      }
      if (kept) return first;
      trouble = "The two were not the same. Nothing was saved. Please start again.";
    } finally {
      if (!kept) first.fill(0);
    }
  }
}
