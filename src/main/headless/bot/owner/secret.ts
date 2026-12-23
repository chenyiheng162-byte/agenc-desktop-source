/** From the passphrase to the secret the wallet service checks. It is made here, in the owner's screen, and nowhere else. */
import { createHash, scrypt, timingSafeEqual } from "node:crypto";

export const MIN_PASSPHRASE = 12;
export const MAX_PASSPHRASE = 160;
const DIFFERENT = 6;
/** What `passphraseProblem` checks, for the page that asks for a new one. */
export const PASSPHRASE_RULES =
  `Use at least ${MIN_PASSPHRASE} English letters, digits or signs, ${DIFFERENT} of them different, with one space between two words and none at the ends.`;

/** One per wallet, public, and never lost: it follows from the owner's address. */
export const saltOf = (ownerAddress: string) => createHash("sha256").update("agenc-market owner v1:" + ownerAddress).digest("hex");

/** Takes about half a second. The caller wipes both buffers after use. */
export function ownerSecret(passphrase: Uint8Array, saltHex: string): Promise<Buffer> {
  if (!/^[0-9a-f]{64}$/.test(saltHex)) throw new Error("The salt is not one of AgenC.");
  return new Promise((resolve, reject) => scrypt(passphrase, Buffer.from(saltHex, "hex"), 32,
    { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}

/**
 * 12 to 160 printable English characters, no space at either end, at least 6 different ones. Null when it is fine.
 * Other letters are refused: the same key gives other bytes on another keyboard or computer, and the wallet stays shut.
 */
export function passphraseProblem(passphrase: Uint8Array): string | null {
  if (passphrase.length < MIN_PASSPHRASE) return `That was too short. Use at least ${MIN_PASSPHRASE} letters.`;
  if (passphrase.length > MAX_PASSPHRASE) return `That was too long. Use at most ${MAX_PASSPHRASE} letters.`;
  if (passphrase.some((byte) => byte < 32 || byte > 126)) return "Use English letters, digits, signs and spaces only.";
  if (passphrase[0] === 32 || passphrase.at(-1) === 32) return "It started or ended with a space. Leave that space out.";
  // On paper two spaces look like one.
  if (passphrase.some((byte, index) => byte === 32 && passphrase[index + 1] === 32)) return "It had two spaces in a row. Use one between words.";
  if (new Set(passphrase).size < DIFFERENT) return "It used too few different letters. Take words that differ.";
  return null;
}

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);
