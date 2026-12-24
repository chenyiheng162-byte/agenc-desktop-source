/**
 * The wallet service writes its sentences for AgenC Desktop. Here there is no Home, no Market and no Jobs to go to, the
 * purse is the bot's, and nobody presses a button. What it says about an order is told in the words of this chat.
 */
import { plain } from "../words.js";

const KNOWN: readonly (readonly [RegExp, string])[] = [
  // Where the money is stands in the sentence before, with its amount.
  [/^Publication was not confirmed\. The job was cancelled\./, "It could not be published, so it was cancelled. There is nothing to do."],
  [/^The transaction failed\. A SOL fee may apply\./, "The transaction failed. At most a network fee was spent."],
  [/^The escrow is funded\. Finish publication/, "The money is held and the job is not published yet. AgenC goes on with it by itself."],
  [/^Paying this from the agent's own money would leave its service on offer/, "Paying this would leave too little for the bot's service on offer. Add money to the bot's wallet, or take the service off offer first."],
  [/ needs more SOL for rent and network fees\.$/, "The bot's wallet needs more SOL for the network."],
  // Its transaction ran out before the marketplace had it.
  [/^The task could not be confirmed\./, "It never reached the marketplace. At most a network fee was spent."],
  [/^Nobody approved this in time\. Nothing was spent\.$/, "Nobody said yes in time. Nothing was spent."],
  [/^The quote expired before funding\./, "The offer ran out before anything was sent. Nothing was spent."],
];
/** A sentence that only sends the reader to a page of AgenC Desktop, or asks for something that is done here in another way. */
const ELSEWHERE = /\b(?:[Oo]n|[Ii]n|[Oo]pen|[Rr]efresh) (?:the )?(?:Market|Home|Jobs|Settings|Notifications|Waiting for you)\b(?!')|\b(?:[Gg]et|[Rr]equest|[Rr]eview) a (?:new|fresh) (?:hire |contest )?quote\b|\bapprove this quote again\b|\bAdd money and approve\b/;

/** The one sentence that names a service. Its provider chose the name, so it is no part of ours. The bot knows which one it asked for. */
const NAMED = /(\byour earlier hire of it) \(.*\)(?= is not finished\b)/;

export function ours(text: string): string {
  const line = plain(text, 400).replace(/\s+/g, " ").replace(NAMED, "$1");
  const known = KNOWN.find(([pattern]) => pattern.test(line));
  if (known) return known[1];
  const kept = line.split(/(?<=[.!?])\s+/).filter(sentence => !ELSEWHERE.test(sentence)).join(" ")
    .replace(/\bYour agent\b/g, "The bot").replace(/\byour agent\b/g, "the bot")
    .replace(/\b[Tt]he agent's (?:balance|wallet|own money)\b/g, match => `${match.startsWith("T") ? "The" : "the"} bot's wallet`)
    .replace(/\byour main balance\b/g, "your wallet").replace(/\bYour main balance\b/g, "Your wallet")
    .replace(/\bMarket\b/g, "AgenC").trim();
  return plain(kept, 300);
}
