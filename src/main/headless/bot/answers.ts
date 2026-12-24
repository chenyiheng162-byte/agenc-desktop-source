/** The one place where an error becomes an answer, for a chat and for the owner's screen alike. */
import { WalletClientError } from "../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, type Again, type ErrorWord, type ToolAnswer } from "./contract.js";
import { COMMAND, short } from "./words.js";

export type Refusal = Extract<ToolAnswer, { ok: false }>;

export const failed = (error: ErrorWord, message: string, again: Again = "never", data?: Record<string, unknown>): Refusal =>
  ({ ok: false, error, message: short(message), again, ...(data && { data }) });

const ofWallet: Partial<Record<string, [ErrorWord, Again]>> = {
  NOT_FOUND: ["gone", "never"], BAD_REQUEST: ["bad_input", "now"], NOT_ENOUGH_MONEY: ["low_money", "later"],
  APPROVAL_REQUIRED: ["over_limit", "never"], NEEDS_APPROVAL: ["over_limit", "never"], PRICE_CHANGED: ["changed", "now"],
  NETWORK: ["offline", "later"], BUSY: ["busy", "later"],
};

/** Sentences that send somebody to a page, a switch or a program that only AgenC Desktop has. */
const ONLY_IN_DESKTOP = /\b(?:refresh|earns|settings|waiting for you|job room|room check|updated app|update market|(?:the|this) (?:selected )?(?:worker|room))\b|^(?:review|check|open|edit|approve)\b.*\b(?:market|jobs|home)\b/i;
/** What the wallet service said, without what only fits the windows of AgenC Desktop, which it was written for. */
export function walletWords(message: string, instead = "AgenC could not do this just now. Nothing was confirmed. Ask for the status, then try again."): string {
  // This bot works by hand and has no room. What fails then is the short check whether it is there, on a computer under load.
  if (/\broom (?:cannot take|is not ready|needs its)\b/i.test(message)) return "This computer is too busy right now. Nothing was sent. Try again in a minute.";
  const left = message.split(/(?<=[.!?])\s+/).filter(sentence => !ONLY_IN_DESKTOP.test(sentence)).join(" ")
    .replace(/ in (?:Market|Jobs)\b(?!')/g, "").replace(/\ba (?=Market\b)/g, "an ").replace(/(?<!AgenC )\bMarket\b/g, "AgenC");
  return /^(?:$|(?:try|submit|take|give) )/i.test(left) ? instead : left;
}

/** What Node and SQLite say of a disk that takes nothing more (-122: this account's share of it), and of files that are closed to this account. */
const FULL = /\b(?:ENOSPC|EFBIG): |\b(?:system error -122|disk is full|disk I\/O error)\b/i, CLOSED = /\b(?:EACCES|EPERM|EROFS): |\b(?:unable to open database file|readonly database)\b/i;
/** No other call helps then, so it is named. Null: it is something else. */
export function ofDisk(said: string): BotFailure | null {
  const words = FULL.test(said) ? "This computer has no space left, so AgenC cannot save what it does. When there is room again"
    : CLOSED.test(said) ? "This computer does not let AgenC save its files in ~/.agenc-market. When it does again" : null;
  return words === null ? null : new BotFailure("failed", `${words}, ask for market_status before anything else.`, "later");
}

/** Every error ends here. The sentence of a part of AgenC and of the wallet service is safe to show, any other is not. */
export function answerOf(error: unknown): Refusal {
  if (error instanceof BotFailure) return failed(error.error, error.message, error.again, error.data);
  if (error instanceof WalletClientError) {
    // The wallet service signs for one revision of the marketplace. Its sentence names revisions, a bot needs the next step.
    if (error.code === "NOT_AVAILABLE" && error.message.startsWith("The marketplace program ")) {
      return error.retryable ? failed("busy", "The marketplace is being updated. Nothing was sent. Try again later.", "later")
        : failed("failed", `This AgenC is too old for the marketplace. Nothing was sent. Ask the person, then run: ${COMMAND} update`);
    }
    // No refusal: the service had a fault and says itself that nothing was changed, so the same call is right again. With
    // "never" a bot would end its round of jobs here.
    if (error.code === "INTERNAL") return failed("busy", "AgenC could not do this just now. Nothing was changed. Try again in a minute.", "later");
    // Nothing was sent, so the same call is right at once.
    if (error.code === "NOT_AVAILABLE" && /\bdid not reach the network\b/i.test(error.message)) return failed("busy", walletWords(error.message), "now");
    const [word, again] = ofWallet[error.code] ?? ["failed", "never"], said = walletWords(error.message);
    // A strict bot goes by the field, not by the words: where these say "again", the field does not say "never".
    const more = error.retryable || (again === "never" && /\bagain\b/i.test(said));
    return failed(more && word === "failed" ? "busy" : word, said, more ? "later" : again);
  }
  const disk = ofDisk(String((error as Error | null)?.message));
  return disk ? answerOf(disk) : failed("failed", "Something went wrong inside AgenC. Nothing was confirmed. Ask for the status before trying again.", "later");
}
