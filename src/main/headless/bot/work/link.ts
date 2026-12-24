/** How a person names a job: by its address or its link on the marketplace, with whatever words stand around it. */
import { BotFailure } from "../contract.js";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** A link anywhere in a text, also without its beginning. */
export const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)[^\s"'<>()[\]]*/gi;
const TASK_PAGE = /^(?:https?:\/\/)?agenc\.ag\/tasks\/([0-9A-Za-z]+)\/?(?:[?#].*)?[.,;:!*`~]*$/i;
const HOW = "Name it by its address, or by its link that begins with https://agenc.ag/tasks/.";

/** How many bytes a text in base58 stands for: 32 are an address on Solana, 64 a signature. 0: it is none. */
export function bytesOf(text: string): number {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,88}$/.test(text)) return 0;
  let value = 0n;
  for (const char of text) value = value * 58n + BigInt(BASE58.indexOf(char));
  return /^1*/.exec(text)![0].length + (value === 0n ? 0 : Math.ceil(value.toString(16).length / 2));
}
const isAddress = (text: string): boolean => bytesOf(text) === 32;

/** The address of the one task that is named. Of a link only the address is used, and only when it leads to the marketplace. */
export function taskOf(text: string): string {
  const named = (text.match(LINK) ?? []).map(link => TASK_PAGE.exec(link)?.[1] ?? "");
  if (!named.every(isAddress)) throw new BotFailure("bad_input", `That is not a link to a job on agenc.ag. ${HOW}`, "now");
  // Count any other address outside the links, including a Markdown label.
  const rest = text.replace(LINK, " ");
  for (const word of rest.match(/[0-9A-Za-z]+/g) ?? []) if (isAddress(word)) named.push(word);
  const [task, more] = new Set(named);
  if (!task || more) throw new BotFailure("bad_input", more ? "Name one job, not several." : `Which job? ${HOW}`, "now");
  return task;
}
