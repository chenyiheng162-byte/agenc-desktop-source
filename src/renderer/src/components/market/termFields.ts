/**
 * The fields of a service's terms speak in dollars, minutes and percent. What is kept stays in whole cents, seconds and
 * basis points. A text is read digit by digit, never through a float, and a field nobody typed in gives back exactly
 * what it was opened with, also a time that is no whole number of minutes.
 */
import { useState } from "react";

/** How one field shows a kept number, and reads a text. NaN: the text is no such amount. Null: the field may be empty. */
export interface TermUnit {
  readonly show: (kept: number) => string;
  readonly read: (text: string) => number | null;
}

/** 150 is "1.50". */
function hundredths(kept: number): string {
  const digits = String(kept).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** "1.5" is 150: the digits themselves, with two after the point. So are "1." and ".5", as in the field of the price. */
function fromHundredths(text: string): number {
  const match = /^(?=\.?\d)(\d{0,13})(?:\.(\d{0,2}))?$/.exec(text.trim());
  return match === null ? NaN : Number(match[1]! + (match[2] ?? "").padEnd(2, "0"));
}

const wholeNumber = (text: string): number => (/^\d{1,15}$/.test(text.trim()) ? Number(text) : NaN);
const counted = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

/** Cents, in dollars. */
export const DOLLARS: TermUnit = { show: hundredths, read: fromHundredths };
/** Cents, in dollars, or no limit when empty. */
export const DOLLARS_OR_NONE: TermUnit = { show: hundredths, read: text => (text.trim() === "" ? null : fromHundredths(text)) };
/** Basis points, in percent: 250 is "2.5". */
export const PERCENT: TermUnit = { show: kept => hundredths(kept).replace(/\.?0+$/, ""), read: fromHundredths };
/** Seconds, in whole minutes. A kept time that is none is written out: 100 is "1 minute 40 seconds". */
export const MINUTES: TermUnit = {
  show: kept => {
    const seconds = kept % 60, minutes = (kept - seconds) / 60;
    return seconds === 0 ? String(minutes) : [...(minutes > 0 ? [counted(minutes, "minute")] : []), counted(seconds, "second")].join(" ");
  },
  read: text => wholeNumber(text) * 60,
};
/** How many jobs at the same time. The wallet takes 0 as its own choice of five: that is the empty field. */
export const AT_ONCE: TermUnit = { show: kept => (kept === 0 ? "" : String(kept)), read: text => (text.trim() === "" ? 0 : wholeNumber(text)) };

/** One field: its text, and the number it stands for. */
export function useTermField(unit: TermUnit, kept: number | null | undefined) {
  const [opened] = useState(() => ({ kept: kept ?? null, text: kept == null ? "" : unit.show(kept) }));
  const [text, setText] = useState(opened.text);
  return { text, setText, value: text === opened.text ? opened.kept : unit.read(text), show: (next: number | null) => setText(next === null ? "" : unit.show(next)) };
}
