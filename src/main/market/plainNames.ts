/**
 * The names of other people's services and jobs, as the panel and the notices
 * put them beside the app's own words ("Hire <name> for 1.00 USDC").
 *
 * Such a name is one line with nothing unseen in it (`plainName`). Longer
 * texts and deliveries pass as they are: a decision is bound to them, and the
 * screen says where they hold something hidden (`shownWords`). The person's
 * own agents and services are not touched.
 */
import type { MarketCallResult } from "../../shared/market.js";
import { plainName } from "../../shared/strangersWords.js";
import type { WalletMethod } from "../../vendor/agenc-wallet/protocol.js";

/** Requests whose answers name what other people offer or ask for. */
const OTHERS = /^(?:activity|approvals|child|jobs|market|work)\.|^wallet\.quote(?:Hire|Post)$/;
const NAMES: ReadonlySet<string> = new Set(["name", "title"]);
/** A line of the history is Market's own sentence around such a name. */
const HISTORY_NAMES: ReadonlySet<string> = new Set(["text"]);

/** The value with every name in it plain. The same object when nothing changed. */
export function plainNames<T>(value: T, names: ReadonlySet<string> = NAMES): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => plainNames(item, names));
    return (items.some((item, index) => item !== value[index]) ? items : value) as T;
  }
  let changed = false;
  const fields = Object.entries(value).map(([key, part]) => {
    const next = typeof part === "string" ? (names.has(key) ? plainName(part) : part) : plainNames(part, names);
    changed ||= next !== part;
    return [key, next] as const;
  });
  return (changed ? Object.fromEntries(fields) : value) as T;
}

/** The answer to one request of the panel, with other people's names in one plain line. */
export function withPlainNames(method: WalletMethod, answer: MarketCallResult): MarketCallResult {
  if (!answer.ok || !OTHERS.test(method)) return answer;
  const result = plainNames(answer.result, method === "activity.list" ? HISTORY_NAMES : NAMES);
  return result === answer.result ? answer : { ...answer, result };
}
