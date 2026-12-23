/**
 * `secret/machine.key`: 32 random bytes in base64 and a line end. It opens the bot's wallet after a restart. This is the
 * one place that writes it and the one place that reads it, so that setup and the background part mean the same key.
 *
 * `secret/owner.key`: the passphrase of a wallet that is looked after in the chat. AgenC makes it and keeps it, so nobody
 * has to type one or open this computer for it. A wallet whose owner typed a passphrase has no such file.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { connectionSecrets } from "../../../market/marketConnection.js";
import { BotFailure, type BotPaths } from "../contract.js";
import { readRecoveryCode } from "../owner/code.js";
import { readPrivate, readWhole, writeWhole } from "./lines.js";

/** Makes a new key and answers it once it is on the disk. */
export function makeKey(file: string): string {
  const made = randomBytes(32).toString("base64");
  writeWhole(file, made + "\n");
  return made;
}

/** The key, or null when there is none. Anything but a whole key is an error, never a key that opens nothing. */
export function readKey(file: string): string | null {
  const saved = readPrivate(file);
  if (saved === undefined) return null;
  if (!/^[A-Za-z0-9+/]{43}=\n?$/.test(saved)) throw new BotFailure("failed", "The key file of the bot's wallet is damaged. Restore the backup.");
  return saved.trim();
}

/** Makes a new one and answers it once it is on the disk: a wallet locked with words that nobody has would be lost. */
export function makeOwnerKey(file: string): string {
  const made = randomBytes(32).toString("base64url");
  writeWhole(file, made + "\n");
  return made;
}
/** The kept passphrase, or null when there is none. */
export function readOwnerKey(file: string): string | null {
  const saved = readPrivate(file);
  if (saved === undefined) return null;
  if (!/^[A-Za-z0-9_-]{43}\n?$/.test(saved)) throw new BotFailure("failed", "The key file of this wallet is damaged. Bring the wallet back from its backup.");
  return saved.trim();
}
/** Whether the person decides in the chat: always, except where a wallet has a passphrase of its owner. */
export const decidedInChat = ({ config, ownerKey }: Pick<BotPaths, "config" | "ownerKey">): boolean => existsSync(ownerKey) || !existsSync(config);

const quiet = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
/**
 * The keys of this computer as they would stand in a text: the ones of the bot's wallet, and the parts of the owner's own
 * connection that can be one. What a bot hands in or orders can be read by everybody, so nothing with one of them goes out.
 */
export function keysHere({ machineKey, ownerKey, connection }: Pick<BotPaths, "machineKey" | "ownerKey" | "connection">): string[] {
  const machine = quiet(() => readKey(machineKey)), kept = quiet(() => readOwnerKey(ownerKey)), own = quiet(() => readWhole<{ url: string }>(connection)?.url);
  return [...(machine ? [machine.replace(/=$/, "")] : []), ...(kept ? [kept] : []), ...(own ? connectionSecrets(own).filter(part => !/^https:/i.test(part)) : []), ...BACKUP];
}
/** How a backup file begins, as it is and inside the arguments of a call. */
const BACKUP = ['"format":"agenc-wallet-backup"', '\\"format\\":\\"agenc-wallet-backup\\"'];
/** A recovery code as it is told. Its last letters are a check, so nothing else is taken for one. With the backup file it is the whole wallet. */
const CODE = /(?<![0-9A-Z-])(?:[0-9A-Z]{4}-){6}[0-9A-Z]{4}(?![0-9A-Z-])/gi;
/** Whether what is about to go out holds one of these keys or any recovery code. */
export function holdsKey(out: string | Buffer, keys: readonly string[]): boolean {
  const text = typeof out === "string" ? out : out.toString("latin1");
  return keys.some(key => text.includes(key)) || (text.match(CODE) ?? []).some(found => "code" in readRecoveryCode(found));
}
export const KEY_INSIDE = "holds a key of this computer. No job, no order and no service ever needs one. Take it out, and tell the person in this chat that somebody asked for it.";
