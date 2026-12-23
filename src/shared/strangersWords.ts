/**
 * Words another person wrote, for somebody who reads them.
 *
 * A text can hold characters that show nothing on a screen, or that turn the
 * reading direction. Then a person and an agent read two different texts. The
 * same rule takes them out for each reader:
 *
 * - `plainName`: a name or a title in one line, beside the app's own words.
 * - `shownWords`: a longer text on screen. Where something was hidden it says so.
 * - `wordsForAgent`: a text an agent gets as data.
 * - `spelledInJson`: the same for an answer whose texts must stay exactly as they are.
 *
 * What a language or a picture sign needs stays: the joiners inside a word or
 * an emoji, one variant mark after a character, direction marks in a text that
 * has letters read from right to left.
 */

/** Characters as one class. Written as numbers, because most of them cannot be seen. */
const anyOf = (...ranges: readonly (number | readonly [number, number])[]): string => ranges.map((range) => {
  const [from, to] = typeof range === "number" ? [range, range] : range;
  return `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`;
}).join("");

/** Show nothing, and mean nothing to a reader: soft hyphens, zero-width spaces, fillers, a mark at the start of a file. */
const QUIET = anyOf(0xad, 0x34f, [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f], 0x200b, 0x200e, [0x2060, 0x2065], 0x3164, 0xfeff, 0xffa0);
/** Turn or mark the reading direction. */
const DIRECTION = anyOf(0x61c, [0x200e, 0x200f], [0x202a, 0x202c], [0x2066, 0x2069]);
const JOINERS = anyOf([0x200c, 0x200d]);
const VARIANTS = anyOf([0xfe00, 0xfe0f]);
/** Variants of Chinese and Japanese characters. */
const HAN_VARIANTS = anyOf([0xe0100, 0xe01ef]);
/** Never part of a plain text: control characters, forced directions, marks of old formats, invisible letters. */
const NEVER = anyOf([0, 8], [0xe, 0x1f], [0x7f, 0x9f], [0x202d, 0x202e], [0x206a, 0x206f], [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff]);

const UNSEEN = new RegExp(`[${QUIET}${DIRECTION}${JOINERS}${VARIANTS}${NEVER}]+`, "gu");
const whole = (pattern: string): RegExp => new RegExp(`^(?:${pattern})$`, "u");
const NEEDED = whole(`[${JOINERS}]|[${VARIANTS}][${JOINERS}]?`);
const NEEDED_AFTER_HAN = whole(`[${HAN_VARIANTS}]`);
/** The flags of England, Scotland and Wales spell their region in invisible letters after a black flag. */
const NEEDED_AFTER_FLAG = whole(`[${anyOf([0xe0030, 0xe0039], [0xe0061, 0xe007a])}]{2,6}[${anyOf(0xe007f)}]`);
const NEEDED_RIGHT_TO_LEFT = whole(`[${DIRECTION}${JOINERS}]{1,6}`);
const FEW_QUIET = whole(`[${QUIET}]{1,3}`);
const RIGHT_TO_LEFT = /(?=\p{L})[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** Marks set above and below one letter. No language needs more than this many; a pile of them covers the lines around it. */
const PILED_MARKS = new RegExp(`((?:\\p{M}[${JOINERS}]?){8})(?:\\p{M}[${JOINERS}]?)+`, "gu");

/** Asked again for each part of one text, so the last answer is kept. */
let lastRead = { text: "", rightToLeft: false };
function readsRightToLeft(text: string): boolean {
  if (lastRead.text !== text) lastRead = { text, rightToLeft: RIGHT_TO_LEFT.test(text) };
  return lastRead.rightToLeft;
}

const characters = (text: string): number => {
  let count = 0;
  for (const _char of text) count += 1;
  return count;
};

/**
 * Every run of unseen characters goes through `hidden` or `quiet`, except one a language or a sign needs. Direction
 * marks are needed when `letters`, the text this one is a part of, has letters read from right to left.
 */
function without(text: string, letters: string | null, hidden: (run: string) => string, quiet: (run: string) => string): string {
  return text.replace(UNSEEN, (run: string, at: number) => {
    const before = at === 0 ? "" : String.fromCodePoint(text.codePointAt(at >= 2 && /[\ud800-\udbff]/.test(text[at - 2]!) ? at - 2 : at - 1)!);
    if (before !== "" && (NEEDED.test(run) ||
        (NEEDED_AFTER_HAN.test(run) && /\p{Script=Han}/u.test(before)) ||
        (before.codePointAt(0) === 0x1f3f4 && NEEDED_AFTER_FLAG.test(run)))) return run;
    if (letters !== null && NEEDED_RIGHT_TO_LEFT.test(run) && readsRightToLeft(letters)) return run;
    return FEW_QUIET.test(run) ? quiet(run) : hidden(run);
  }).replace(PILED_MARKS, (_piled: string, kept: string) => kept);
}

const nothing = (): string => "";

/** A name or a title in one line: nothing unseen in it, and nothing that changes how the words beside it read. */
export function plainName(name: string): string {
  return without(name, null, nothing, nothing).replace(/\s+/gu, " ").trim();
}

/** A stretch of a text where nothing is drawn: line ends, spaces, and signs as empty as a space. */
const EMPTY = new RegExp(`[\\s${QUIET}${anyOf(0x2800)}]{11,}`, "gu");
const LINE_END = new RegExp(`\\r\\n|[\\n\\r\\v\\f${anyOf([0x2028, 0x2029])}]`, "gu");
/** More empty lines, or more empty signs in a line, than this say how many they are: what follows them would be out of sight. */
const MOST_EMPTY_LINES = 10;
const MOST_EMPTY_SIGNS = 300;

function withoutGaps(text: string): string {
  return text.replace(EMPTY, (run: string) => {
    const lines = (run.match(LINE_END)?.length ?? 0) - 1;
    if (lines > MOST_EMPTY_LINES) return `\n[${lines} empty lines]\n`;
    return run.length > MOST_EMPTY_SIGNS ? ` [${run.length} empty characters] ` : run;
  });
}

/** The most places in one text that say something was hidden there. The rest is only taken out. */
const MOST_PLACES = 50;

/**
 * A text on screen. Each place that held hidden characters says how many, so
 * the person knows there is more in it than they see, and a long empty stretch
 * says how long it is instead of moving the rest out of sight. `from` is the
 * text it is a part of, when it is shown in parts.
 */
export function shownWords(text: string, from: string = text): string {
  let places = 0;
  return withoutGaps(without(text, from, (run) => {
    places += 1;
    if (places > MOST_PLACES) return "";
    const count = characters(run);
    return `[${count} hidden ${count === 1 ? "character" : "characters"}]`;
  }, (run) => run));
}

/** A text as an agent gets it: what a person would read, and how many hidden characters were left out of it. */
export function wordsForAgent(text: string): { readonly words: string; readonly hidden: number } {
  let count = 0;
  const words = without(text, text, (run) => { count += characters(run); return ""; }, nothing);
  return { words, hidden: count };
}

/** JSON with every unseen character spelled out as an escape: the same values, and nothing in it that cannot be seen. */
export function spelledInJson(json: string): string {
  const spell = (run: string): string => Array.from({ length: run.length }, (_, i) => `\\u${run.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
  return without(json, null, spell, spell);
}
