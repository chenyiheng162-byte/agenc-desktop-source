/**
 * The recovery code: the password of the backup file. 130 random bits, so
 * the file alone is useless to everybody, also when it went through a chat.
 * Seven groups of four letters and digits. The letters I, L, O and U are left
 * out, because on paper they look like others. The last two are a check, so
 * that a slip is named by itself when a wallet is brought back.
 */
import { createHash, randomBytes } from "node:crypto";

/** On every page that shows the code or takes it: the file goes through the chat, and a bot looks at its screen when somebody asks it something. */
export const UNSEEN = "Write nothing to your bot while the code stands here: it can see this screen.";

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DATA = 26;
const LENGTH = 28;

function check(data: string): string {
  const [first, second] = createHash("sha256").update(`agenc recovery code\n${data}`).digest();
  return LETTERS[first! & 31]! + LETTERS[second! & 31]!;
}

const grouped = (code: string): string => code.match(/.{1,4}/g)!.join("-");

/** "K7QF-2M9X-...": what is shown once, and the password of the backup. */
export function newRecoveryCode(): string {
  let data = "";
  // 32 letters divide a byte evenly, so every letter is equally likely.
  for (const byte of randomBytes(DATA)) data += LETTERS[byte & 31];
  return grouped(data + check(data));
}

export type CodeReading = { readonly code: string } | { readonly problem: string };

/** What the person typed, in any case and with any spaces or dashes, as the code it stands for. */
export function readRecoveryCode(text: string): CodeReading {
  const clean = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== LENGTH) {
    return { problem: `The code has ${LENGTH} letters and digits. These were ${clean.length}.` };
  }
  const wrong = [...clean].findIndex((letter) => !LETTERS.includes(letter));
  if (wrong !== -1) return { problem: `"${clean[wrong]}" is never part of a code. Look at group ${Math.floor(wrong / 4) + 1}.` };
  if (check(clean.slice(0, DATA)) !== clean.slice(DATA)) return { problem: "One of the letters is not right. Compare it with your note, group by group." };
  return { code: grouped(clean) };
}
