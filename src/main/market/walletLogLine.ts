/**
 * How a line the wallet service writes goes into the app log. A line that
 * says a job cannot be funded names the address, what it holds, what the
 * claim needs and what to add (rt6-a: it stopped at "... fee headroom
 * 1000000. Fund "), so a line is kept up to a bound such a sentence fits in.
 * The caller has already taken the connection out of it.
 */
export const WALLET_LOG_LINE_MAX = 1500;

/** Control characters and marks that turn the reading direction. A line can quote an answer from outside. */
const NOT_FOR_A_LOG = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u{2028}-\u{202e}\u{2066}-\u{2069}]/gu;

/** One line, bounded, and nothing in it that a terminal would act on. */
export function walletLogLine(safe: string): string {
  return `market: ${safe.slice(0, WALLET_LOG_LINE_MAX).replace(NOT_FOR_A_LOG, " ")}`;
}
