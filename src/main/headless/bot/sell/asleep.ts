/**
 * A service that stays on offer while the computer sleeps. Only the owner chooses it, for one service, with the
 * passphrase. Nothing can take it off during a sleep, and an order waits until the bot looks. So something has to wake
 * the bot: routines of the chat app, which the bot proposes. In the chat the yes to the service is for its routine too.
 */
import type { Ask, BotContext, Quote } from "../contract.js";
import { words } from "../money.js";
import { ROUTINE, routineKnown } from "../routine.js";
import { inChat, quoted } from "../words.js";
import { BY_BOT } from "./figures.js";
import type { Service } from "./services.js";
import { fingerprint, hoursWords, placesWords, priceOf, publicText, type ServiceTerms } from "./terms.js";

/** Less time than this is over before a sleeping computer is looked at. The wallet service holds the same line. */
export const LEAST_HOURS = 2;
/** In the chat, where nobody named a time. A routine that looks every 2 hours has several chances then. */
export const USUAL_HOURS = 8;
/** How often a routine has to look, so that an order is done in its time. */
export const every = (hours: number) => hours >= 8 ? "every 2 hours" : hours >= 4 ? "every hour" : "every 30 minutes";

/** What the owner reads after the yes. The chat hears the part behind the colon as the bot's next step. */
export const ASLEEP_WHEN = { outcome: "The service stays on offer, also while the computer sleeps.", next: "Write to your bot now: Set up the routines for my orders." };

/** For the bot, wherever it reads about such a service. */
export const asleepWords = (ctx: BotContext): string => !ctx.chat ? "An order waits until you look. That needs routines: when the person has none for it yet, propose the ones in data.routines once."
  : `An order waits until a routine looks.${routineKnown(ctx) ? "" : " When the person has none yet, offer the one in data.routines once."}`;

const upper = (words: string) => words[0]!.toUpperCase() + words.slice(1);
/** What a chat app can start by itself, in words to copy. */
export interface Routine { when: string; then: string }
/** The public page that counts the orders of a seller's services. A routine can watch it and wakes the bot after a change. */
const PAGE = "https://api.agenc.ag/api/explorer/listings?provider=";
export async function routinesFor(ctx: BotContext, service: Service): Promise<Routine[]> {
  // One for everything, as often as the question said.
  if (ctx.chat) return [{ when: upper(every(service.terms.hours)), then: ROUTINE }];
  const found = await ctx.reader.call("market.find", { query: service.name }).catch(() => null);
  const seller = found?.services.find(row => row.listing === service.listing)?.provider;
  const { hours } = service.terms;
  return [
    ...(seller ? [{ when: `Watch the web page ${PAGE}${seller}`, then: `When totalHires of ${quoted(service.name)} goes up: ask AgenC Market for market_status with routine true, do the order it names and hand it in. When it names none, start no job.` }] : []),
    // With the page watched this one is the net below it. Alone it has to come often enough for an order to be done in its time.
    { when: seller ? hours >= 16 ? "Every 4 hours" : "Every 2 hours" : upper(every(hours)),
      then: "Ask AgenC Market for market_status with routine true. Go on with work in hand, or do the order it names and hand it in. When it names none, start no job. Say nothing when nothing changed." },
  ];
}
export const routineWords = (service: Pick<Service, "name">, routines: readonly Routine[]) =>
  `${quoted(service.name)} stays on offer while this computer sleeps. Propose ${routines.length > 1 ? "these routines" : "this routine"} to the person, and set ${routines.length > 1 ? "them" : "it"} up after their yes. ${
    routines.map(({ when, then }, at) => `${at + 1}. ${when}. ${then}`).join(" ")}`;

export const isOnlySleep = (quoteId: string | null) => quoteId?.startsWith("asleep-") === true;
/** Whether it stays on offer after this change. Too short a time to deliver ends it. */
export const stays = (service: Pick<Service, "asleep">, terms: ServiceTerms, asked: boolean | undefined) => asked === true || (service.asleep && terms.hours >= LEAST_HOURS);
/** Names the decision together with everything else in it. */
export const asleepDecision = (terms: ServiceTerms, rest = fingerprint("only-asleep", terms)) => fingerprint("asleep", terms, [rest]);

/** Only the sleep is new: nothing is paid, and nothing goes to the marketplace. */
export function sleepQuote(ctx: BotContext, ask: Ask, service: Service): Quote {
  const { terms } = service;
  return {
    quoteId: `asleep-${ask.id}`, expiresAt: ctx.now() + 30 * 60_000,
    heading: `Keep the service "${terms.name}" on offer while the computer sleeps`,
    lines: [
      { label: "Buyers pay", value: `${words(priceOf(terms))} for each order` },
      { label: "Time to deliver", value: `${hoursWords(terms.hours)}, counted from the order` },
      { label: "On offer", value: "" },
      { label: "Orders", value: placesWords(terms.places) },
    ],
    text: publicText(terms), ...BY_BOT, total: "nothing", costs: [], paidBy: "nobody", fingerprint: fingerprint("only-asleep", terms),
  };
}

/** Says in the owner's words what staying on offer means, in any request about a service. `instead`: the one that stays on offer until then. */
export function whileAsleep(quote: Quote, terms: ServiceTerms, instead?: Pick<Service, "name">): Quote {
  const said: Quote["lines"] = inChat() ? [
    { label: "On offer", value: `also while the bot sleeps. A routine looks for orders ${every(terms.hours)}${instead ? `. ${quoted(instead.name)} is then on offer only while the bot waits for orders` : ""}` },
  ] : [
    { label: "On offer", value: "always" },
    { label: "While asleep", value: "Stays on offer while the computer sleeps. An order then waits until your bot looks. That needs a routine in Grok." },
  ];
  // "On offer" stands in every quote of a service, and says the opposite there.
  return { ...quote, lines: quote.lines.flatMap(line => line.label === "On offer" ? said : [line]) };
}
