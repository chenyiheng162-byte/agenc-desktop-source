/**
 * Text a person says yes to, as it really is. A line break or a direction character left out makes a command read as something
 * else, so what does not show by itself is written out as its code point.
 */

/** Control, format, direction and zero-width characters. */
const UNSEEN = String.raw`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]`;
/** Blanks that look like a plain space and are none: a shell does not end a word there. */
const ODD_BLANK = String.raw`[^\P{Zs} ]|⠀`;
/** The joiners inside one emoji only make it one picture. */
const EMOJI = String.raw`\p{Extended_Pictographic}\p{Emoji_Modifier}?️?(?:‍\p{Extended_Pictographic}\p{Emoji_Modifier}?️?)*|[0-9#*]️⃣`;
/** Persian, Hindi and other scripts need a joiner between two letters. */
const JOINED_LETTERS = String.raw`(?<=[\p{L}\p{M}])[‌‍](?=[\p{L}\p{M}])`;

const ONE_LINE = new RegExp(UNSEEN, "gu");
const EXACT = new RegExp(String.raw`(${EMOJI})|(?![\n\t])${UNSEEN}|${ODD_BLANK}`, "gu");
const PROSE = new RegExp(String.raw`(${EMOJI}|${JOINED_LETTERS})|(?![\n\t])${UNSEEN}`, "gu");

const written = (char: string): string => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`;
const keep = (match: string, kept?: string): string => kept ?? written(match);
/** What an agent sent may hold a number, or nothing, where a text belongs. */
const plain = (value: unknown): string => typeof value === "string" ? value : String(value ?? "");

/** For a name, a value or an address on one line: a line break is written out too. */
export const spellOutHidden = (text: string): string => plain(text).replace(ONE_LINE, written);

/** For what will run, be opened or be written: line breaks and tabs stay as they are. */
export const exactText = (text: string): string => plain(text).replace(/\r\n/g, "\n").replace(EXACT, keep);

/** For sentences: the blanks and joiners that writing needs stay as well. */
export const readableText = (text: string): string => plain(text).replace(/\r\n/g, "\n").replace(PROSE, keep);

/** A command given as a list of words, each quoted where a shell would need it, so that it reads as the command it is. */
export const commandLine = (words: readonly string[]): string =>
  words.map(word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(" ");
