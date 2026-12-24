import { MARKET_DELIVERY_STORE } from "../../../../shared/deliveryStore.js";

/** This computer and the network it stands in: names without a dot, the names kept for them, and their address ranges. */
const INNER_NAME = /^[^.]*$|\.(?:localhost|local|internal|lan|home\.arpa)$/;
const INNER_IPV4 = /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/;

function isInnerHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  // The parser writes every form of an address one way. Public IPv6 addresses start with 2 or 3; 2002 carries an IPv4 one.
  if (host.startsWith("[")) return !/^\[[23][0-9a-f]{3}:/.test(host) || host.startsWith("[2002:");
  return INNER_NAME.test(host) || INNER_IPV4.test(host);
}

/**
 * Whether an address another person gave is a web address this app opens. It must read as it opens: no name before the
 * host, nothing invisible and nothing that turns the reading direction. One in the person's own network stays text.
 */
export function isWebAddress(address: string): boolean {
  if (!/^https:\/\/[^\s]+$/i.test(address) || /[\\\p{Cc}\p{Cf}]/u.test(address) || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.hostname !== "" && !url.username && !url.password && !isInnerHost(url.hostname);
}

/**
 * Whether an address is the delivery itself as the marketplace keeps it, under its own fingerprint. Any other address
 * is a place of the provider's, which can answer with something else each time it is opened.
 */
export function isKeptDelivery(address: string, hash: string | null | undefined): boolean {
  return !!hash && (address === `${MARKET_DELIVERY_STORE.artifactBaseUrl}/artifacts/${hash}` ||
    address === `${MARKET_DELIVERY_STORE.artifactRegistryUrl}/${hash}`);
}

/**
 * A web address for the eye. The host stands there whole, because it says who answers. A long rest is cut in its middle: whoever
 * shows it gives the whole address as the title.
 */
export function shownAddress(address: string): string {
  const host = /^https:\/\/[^/?#]+/i.exec(address)?.[0] ?? "";
  const rest = address.slice(host.length);
  return host === "" || rest.length <= 32 ? address : `${host}${rest.slice(0, 14)}…${rest.slice(-8)}`;
}

/** Said where a delivery opens at an address that is not the marketplace's copy. */
export const OWN_ADDRESS = "The address is the provider's own. It may show something different from what was delivered.";

export interface FoundAddress { readonly at: number; readonly address: string }

const START = /https:\/\//gi;
const END = /[\s<>"'“”‘’`}]/;

/** The web addresses in a text, in their order, at most `most`. Each character is looked at once. */
export function webAddressesIn(text: string, most: number): FoundAddress[] {
  const found: FoundAddress[] = [];
  const start = new RegExp(START);
  for (let match; found.length < most && (match = start.exec(text));) {
    const at = match.index;
    // A bracket the address did not open ends it: (https://example.org/Paris_(Texas)).
    let stop = at + match[0].length, parens = 0, brackets = 0;
    for (; stop < text.length; stop++) {
      const char = text[stop]!;
      if (char === "(") parens++;
      else if (char === "[") brackets++;
      else if ((char === ")" && --parens < 0) || (char === "]" && --brackets < 0) || END.test(char)) break;
    }
    start.lastIndex = stop;
    // Inside explicit delimiters the punctuation belongs to the target, as in [Title](https://example.org/Title!).
    const before = text[at - 1];
    const after = text[stop];
    const delimited = before && after && ["()", "[]", "<>", '""', "''", "“”", "‘’", "``"].includes(before + after);
    const standalone = (!before || before === "\n") && (!after || after === "\n" || after === "\r");
    // The full stop or comma that ends a sentence is not part of the address.
    const punctuation = standalone ? ".,;:?…" : ".,;:!?…";
    let end = stop;
    if (!delimited) while (end > at && punctuation.includes(text[end - 1]!)) end -= 1;
    const address = text.slice(at, end);
    if (isWebAddress(address)) found.push({ at, address });
  }
  return found;
}
