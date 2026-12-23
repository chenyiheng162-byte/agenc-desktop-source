/**
 * The guide in the archive. A private version is tried before anything is public, so nothing in its guide leads to a page
 * that does not know AgenC for Grok Bot yet. The marks around the two ways to get it stand in docs/bot/README.md.
 */
const PUBLIC = /<!-- public -->\n([\s\S]*?)<!-- \/public -->\n/g, PRIVATE = /<!-- private\n([\s\S]*?)-->\n/g;

export function guide(text, isPrivate) {
  const made = text.replace(PUBLIC, isPrivate ? "" : "$1").replace(PRIVATE, isPrivate ? "$1" : "");
  if (/<!--|-->/.test(made)) throw Error("docs/bot/README.md has a mark without its other half.");
  if (isPrivate && /agenc\.ag/.test(made)) throw Error("The guide of a private version names a public page.");
  return made;
}
