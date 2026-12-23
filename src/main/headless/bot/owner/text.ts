/** Words for a terminal: everybody's text in plain English letters, lines folded to the window, spans of time. */
import { plain } from "../words.js";

/** Signs with an English letter that means the same. Any other letter outside ASCII becomes a question mark. */
const DASHES = /[\u2010-\u2015\u2212]/g;
const SAME: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"', "«": '"', "»": '"', "…": "...", "•": "*", "·": "*",
  "×": "x", "ß": "ss", "æ": "ae", "Æ": "Ae", "ø": "o", "Ø": "O", "ł": "l", "Ł": "L", "€": "EUR",
};

/** One sign in English letters: itself, one that means the same, or nothing for the accent NFKD took off its letter. Null: this screen has none for it. */
function english(char: string): string | null {
  const code = char.codePointAt(0)!;
  if (code >= 32 && code < 127) return char;
  return code >= 0x300 && code <= 0x36f ? "" : SAME[char] ?? null;
}
const signs = (text: string, max: number): string => plain(text, max).replace(/\s+/g, " ").replace(DASHES, "-").normalize("NFKD");

/**
 * One paragraph in printable English letters. What somebody wrote can so hold
 * no control sequence and no letter that looks like another one: it cannot
 * redraw this screen, and it looks the same in every terminal.
 */
export function letters(text: string, max = 2_000): string {
  let out = "";
  for (const char of signs(text, max)) out += english(char) ?? "?";
  return out.length > max ? `${out.slice(0, max - 3).trimEnd()}...` : out;
}

/** Whether a question mark stands on the screen for something in this text. */
export function unshown(text: string): boolean {
  for (const char of signs(text, Infinity)) if (english(char) === null) return true;
  return false;
}

/** The same for a text of several paragraphs, such as a brief or a delivery. All of it: a yes counts for all of it. */
export const paragraphs = (text: string): string[] => plain(text, Infinity).split("\n").map((line) => letters(line, Infinity));

/** Fold one paragraph at its spaces. A word longer than the line is cut, never dropped. */
export function fold(text: string, width: number, hang = 0): string[] {
  const lines: string[] = [];
  let line = text;
  let room = width;
  const pad = " ".repeat(Math.min(hang, Math.max(0, width - 10)));
  while (line.length > room) {
    const space = line.lastIndexOf(" ", room);
    const end = space > 0 ? space : room;
    lines.push((lines.length > 0 ? pad : "") + line.slice(0, end));
    line = line.slice(end).trimStart();
    room = width - pad.length;
  }
  lines.push((lines.length > 0 && line.length > 0 ? pad : "") + line);
  return lines;
}

/** "3 hours 10 minutes", "45 seconds". The two largest units, rounded down. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const units: [number, string][] = [[86_400, "day"], [3_600, "hour"], [60, "minute"], [1, "second"]];
  const first = units.findIndex(([size]) => seconds >= size);
  if (first === -1) return "0 seconds";
  const parts: string[] = [];
  let rest = seconds;
  for (const [size, name] of units.slice(first, first + 2)) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${name}${count === 1 ? "" : "s"}`);
  }
  return parts.join(" ");
}

/** An address a person can compare: enough of both ends. */
export function shortAddress(address: string): string {
  const clean = letters(address, 100);
  return clean.length > 20 ? `${clean.slice(0, 6)}...${clean.slice(-6)}` : clean;
}
