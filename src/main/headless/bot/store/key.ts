/**
 * `secret/machine.key`: 32 random bytes in base64 and a line end. It opens the bot's wallet after a restart. This is the
 * one place that writes it and the one place that reads it, so that setup and the background part mean the same key.
 *
 * `secret/owner.key`: the passphrase of a wallet that is looked after in the chat. AgenC makes it and keeps it, so nobody
 * has to type one or open this computer for it. A wallet whose owner typed a passphrase has no such file.
 */
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { connectionSecrets } from "../../../market/marketConnection.js";
import { BotFailure, type BotConfig, type BotPaths } from "../contract.js";
import { botPaths } from "../paths.js";
import { bytesOf, type BotKeys } from "../secrets.js";
import { readCreated, readPrivate, readWhole, writeWhole } from "./lines.js";

/** Makes a new key and answers it once it is on the disk. */
export function makeKey(file: string): string {
  const made = randomBytes(32).toString("base64");
  writeWhole(file, made + "\n", "create");
  return made;
}

/** The key, or null when there is none. Anything but a whole key is an error, never a key that opens nothing. */
export function readKey(file: string): string | null {
  const saved = readCreated(file);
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
const namesIn = (folder: string): string[] => quiet(() => readdirSync(folder)) ?? [];

type Sealed = Record<string, { address?: string; sealed?: string }>;
/** The addresses of the wallet in one folder, the keys that open it, and what stands in its sealed file alone. */
function walletIn({ config, wallet, machineKey, ownerKey, connection }: BotPaths) {
  const machine = quiet(() => readKey(machineKey)), kept = quiet(() => readOwnerKey(ownerKey)), own = quiet(() => readWhole<{ url: string }>(connection)?.url), facts = quiet(() => readWhole<BotConfig>(config));
  const rows = ["", ...namesIn(wallet)].flatMap(network => {
    const vault = quiet(() => readWhole<{ keys?: Sealed; owner?: { keys?: Sealed } }>(join(wallet, network, "vault.json")));
    return [...Object.values(vault?.keys ?? {}), ...Object.values(vault?.owner?.keys ?? {})];
  });
  return {
    addresses: [facts?.bot, facts?.owner, ...rows.map(row => row.address)],
    secrets: [...(machine ? [Buffer.from(machine, "base64")] : []), ...(kept ? [Buffer.from(kept, "base64url")] : [])],
    // A plain word in the address of a connection is no key of it.
    texts: [...rows.map(row => row.sealed), ...(own ? connectionSecrets(own).filter(part => !/^https:/i.test(part) && /\d/.test(part)) : [])],
  };
}

/** How a backup file begins, as it is and inside the arguments of a call. */
const BACKUP = ['"format":"agenc-wallet-backup"', '\\"format\\":\\"agenc-wallet-backup\\"'];
const PIECE = 64;
/** The first letters of the sealed part of a backup, some from its middle and its last ones. It can have many megabytes. */
function piecesOf(file: string): string[] {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd), read = (at: number, length: number) => { const part = Buffer.alloc(length); return part.toString("latin1", 0, readSync(fd, part, 0, length, Math.max(0, at))); };
    const head = read(0, 4_096), begin = head.indexOf('"sealed":"') + 10;
    if (!head.startsWith(`{${BACKUP[0]}`) || begin < 10) return [];
    return [head.slice(begin, begin + PIECE), read(begin + Math.floor((size - begin) / 2), PIECE), read(size - PIECE * 2, PIECE * 2)].flatMap(part => /[A-Za-z0-9+/]{40,}/.exec(part)?.[0] ?? []);
  } finally { closeSync(fd); }
}

/**
 * The keys of this computer, for the look at what goes out (secrets.ts): what a bot hands in or orders can be read by
 * everybody. Those of the wallets that were put aside count as well, money can still lie in one. Read anew for each look,
 * because another wallet can have taken the place of the last one.
 */
export function keysHere(paths: BotPaths): BotKeys {
  const earlier = join(paths.home, "earlier"), wallets = [paths, ...namesIn(earlier).map(name => botPaths(join(earlier, name)))].map(walletIn);
  const addresses = new Set(wallets.flatMap(wallet => wallet.addresses));
  return {
    addresses: [...addresses].flatMap(address => { const key = address && bytesOf(address); return key && key.length === 32 ? key : []; }),
    secrets: wallets.flatMap(wallet => wallet.secrets),
    texts: [...wallets.flatMap(wallet => wallet.texts), ...namesIn(paths.backups).flatMap(name => quiet(() => piecesOf(join(paths.backups, name))) ?? []), ...BACKUP].filter(text => text !== undefined),
  };
}
