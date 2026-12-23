import { spellOutHidden } from "../../../shared/exactText.js";

export { spellOutHidden };

/**
 * A link an MCP server asks the user to open, checked before it is shown.
 * The raw string can hide where it goes: bidi controls reorder it, a
 * lookalike host reads as another site, `trusted.example@evil.example`
 * opens evil.example, and a long link pushes its host out of sight. So the
 * dialog shows the parsed host and origin, which are ASCII, and the full
 * link as the parser serializes it, with everything unusual percent-encoded.
 */
export type ElicitationLink =
  | {
      readonly valid: true;
      /** The full link, serialized: ASCII only. */
      readonly href: string;
      readonly origin: string;
      /** The host the link opens, in ASCII (international names in punycode). */
      readonly host: string;
      /** A user name or password sits before the host. */
      readonly credentials: boolean;
    }
  | {
      readonly valid: false;
      /** The raw text with invisible and direction characters spelled out. */
      readonly shown: string;
    };

export function elicitationLinkOf(raw: string | undefined): ElicitationLink {
  if (raw === undefined) return { valid: false, shown: "" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { valid: false, shown: spellOutHidden(raw) };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { valid: false, shown: spellOutHidden(raw) };
  }
  return {
    valid: true,
    href: url.href,
    origin: url.origin,
    host: url.hostname,
    credentials: url.username.length > 0 || url.password.length > 0,
  };
}
