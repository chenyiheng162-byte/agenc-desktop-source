/**
 * A deadline is typed on the person's own clock and kept as it always was: the same second, written in UTC without a
 * zone ("2026-12-23T02:52"). Drafts and the list of requests to post hold that text, so only the field turns it.
 */

const DAY_MS = 86_400_000;

/** A moment the way a date field writes one: no seconds when there are none. */
function written(ms: number): string {
  const text = new Date(ms).toISOString().slice(0, 19);
  return text.endsWith(":00") ? text.slice(0, 16) : text;
}

/** The kept deadline as a moment, NaN for none or for a text that is no date. */
export function deadlineMs(kept: string): number {
  return kept === "" ? NaN : Date.parse(kept + "Z");
}

/**
 * What was typed on the person's clock, as it is kept. Where the clocks change, the language's own rule for local times
 * decides: a time that is skipped is the one an hour later, a time that comes twice is the first. `clockChangeNote`
 * says so. A text that is no date stays as it is, and the form says that.
 */
export function deadlineFromLocal(typed: string): string {
  const ms = typed === "" ? NaN : new Date(typed).getTime();
  return Number.isNaN(ms) ? typed : written(ms);
}

/** A kept deadline on the person's clock, for the field. */
export function deadlineToLocal(kept: string): string {
  const ms = deadlineMs(kept);
  return Number.isNaN(ms) ? kept : written(ms - new Date(ms).getTimezoneOffset() * 60_000);
}

/**
 * Which second counts, on the days when the clocks change: said under the field. Null at any other time, and for years
 * long gone: they stand there while a year is typed digit by digit, and each town had a time of its own then.
 */
export function clockChangeNote(shown: string, kept: string): string | null {
  const ms = deadlineMs(kept);
  if (Number.isNaN(ms) || ms < 0) return null;
  // Clock times, read as if they were UTC: only their words and their distance are used.
  const typed = deadlineMs(shown), counts = deadlineMs(deadlineToLocal(kept));
  const words = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString("en-US", { timeZone: "UTC", ...options });
  const time = (at: number) => words(at, { hour: "numeric", minute: "2-digit" });
  const day = (at: number) => words(at, { month: "short", day: "numeric" });
  if (typed !== counts) {
    const used = day(counts) === day(typed) ? time(counts) : `${day(counts)}, ${time(counts)}`;
    return `${time(typed)} does not exist on ${day(typed)}, the clocks go forward then. ${used} counts.`;
  }
  const twin = [ms - DAY_MS, ms + DAY_MS].map(at => counts + new Date(at).getTimezoneOffset() * 60_000)
    .find(at => at !== ms && deadlineMs(deadlineToLocal(written(at))) === counts);
  return twin === undefined ? null
    : `${time(typed)} comes twice on ${day(typed)}, the clocks go back then. The ${twin > ms ? "first" : "second"} one counts.`;
}
