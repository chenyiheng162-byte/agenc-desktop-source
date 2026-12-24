/**
 * Backup files on this computer: where they are, what they say about
 * themselves without their code, and what the owner has confirmed. A file on
 * this computer dies with it, so only a confirmed one counts.
 */
import { createHash, randomInt } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { AgentView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { privateFolder } from "../paths.js";
import { holdsCode } from "../secrets.js";
import { decidedInChat } from "../store/key.js";
import { readWhole, writeWhole } from "../store/lines.js";
import type { Home } from "./home.js";

/** The ending AgenC Desktop knows. The file opens there as well, with the same code. */
const ENDING = ".agencbackup";
const START = '{"format":"agenc-wallet-backup"';
const MAX_BYTES = 128 * 1024 * 1024;
const NOTE = "last.json";
/** More than a note with a code ever has. */
const MAX_NOTE_BYTES = 256 * 1024;
/** Letters that are told apart on a phone, for the mark in the file's name. */
const MARK = "ABCDEFGHJKMNPQRSTVWXYZ";

export interface BackupHeader { readonly createdAt: number; readonly network: string; readonly main: string; readonly agents: number }
export interface FoundBackup extends BackupHeader { readonly file: string }

/** What this program noted about the newest backup it made. */
export interface BackupNote {
  readonly v: 1;
  /** The owner's address in it. A wallet that came into this one's place needs a backup of its own. */
  readonly owner: string;
  readonly file: string;
  /** The four letters in the name. */
  readonly mark: string;
  readonly madeAt: number;
  readonly sha256: string;
  /** Services the wallet had when it was made. Null: not known, as after a restore, until they are read once. */
  readonly services: readonly string[] | null;
  /** When the owner said that the file is on another device. */
  readonly confirmedAt: number | null;
}

/** A name a person can find in a chat: four letters that say which one it is, near the start because phones cut long names, and the day. */
export function newBackupName(now: number): { readonly name: string; readonly mark: string } {
  const mark = Array.from({ length: 4 }, () => MARK[randomInt(MARK.length)]).join("");
  return { name: `AgenC-${mark}-backup-${new Date(now).toISOString().slice(0, 10)}${ENDING}`, mark };
}
/** The letters in such a name, also when a chat added to it. */
export const markOf = (name: string): string | null => /AgenC-([A-Z]{4})-backup-/.exec(name)?.[1] ?? null;

/** The part of a backup that is readable without its code, or null when the file is no backup. */
export function readBackupHeader(file: string): BackupHeader | null {
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > MAX_BYTES || info.size < START.length) return null;
    const fd = openSync(file, "r");
    try {
      const head = Buffer.alloc(START.length);
      if (readSync(fd, head, 0, head.length, 0) !== head.length || head.toString("latin1") !== START) return null;
    } finally {
      closeSync(fd);
    }
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<BackupHeader>;
    if (!Number.isSafeInteger(value.createdAt) || typeof value.network !== "string" || typeof value.main !== "string" ||
        !Number.isSafeInteger(value.agents)) return null;
    return { createdAt: value.createdAt!, network: value.network, main: value.main, agents: value.agents! };
  } catch {
    return null;
  }
}

/** The folder Grok names for files that outlast a computer: an update, a recovery or a reset builds a new one and keeps it. */
const lastingFolder = (): string => process.env.AGENC_MARKET_WORKSPACE ?? "/workspace";
const copies = (): string => join(lastingFolder(), "AgenC");

/** Copies of one wallet that stay there. Each backup holds all that the one before it held. */
const COPIES = 3;

/** A second copy there, where it can be written. It is as sealed as the first. */
export function keepCopy(file: string): void {
  if (!statSync(lastingFolder(), { throwIfNoEntry: false })?.isDirectory()) return;
  privateFolder(copies());
  writeWhole(join(copies(), basename(file)), readFileSync(file, "utf8"));
  const main = readBackupHeader(file)?.main;
  for (const old of findBackups([copies()]).filter((backup) => backup.main === main && markOf(backup.file) !== null).slice(COPIES)) unlinkSync(old.file);
}
/** Where the second copy of a backup lies, or null. */
export const copyOf = (file: string): string | null => existsSync(join(copies(), basename(file))) ? copies() : null;

/** A new one takes the place of those before it here: whoever looks for the file finds the one whose code was told last. */
export function onlyThis(home: Home, file: string): void {
  const main = readBackupHeader(file)?.main;
  for (const old of findBackups([home.path("backups")])) if (old.main === main && old.file !== file && markOf(old.file) !== null) unlinkSync(old.file);
}
/** Deletes what holds a code beside the backups, such as a note that a bot wrote. AgenC writes none. Answers whether there was one. */
export function dropCodes(home: Home): boolean {
  let found = false;
  for (const folder of [home.path("backups"), copies()]) {
    for (const entry of existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : []) {
      const file = join(folder, entry.name);
      try {
        if (!entry.isFile() || statSync(file).size > MAX_NOTE_BYTES || readBackupHeader(file) !== null || !holdsCode(readFileSync(file, "latin1"))) continue;
        unlinkSync(file);
        found = true;
      } catch {
        // The backup is as good with it.
      }
    }
  }
  return found;
}

/** Folders a bot or a person puts a received file in. */
export function usualFolders(home: Home, person: string = homedir()): string[] {
  return [home.path("backups"), copies(), person, join(person, "Downloads"), join(person, "Desktop"), join(person, "Documents")];
}

/** Every backup in those folders, the newest first, each content once. */
export function findBackups(folders: readonly string[]): FoundBackup[] {
  const found = new Map<string, FoundBackup>();
  for (const folder of folders) {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(folder, name);
      // A chat may add to the name of a file, so the content decides.
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      const header = readBackupHeader(file);
      if (header === null) continue;
      const key = `${header.createdAt} ${header.main}`;
      if (!found.has(key)) found.set(key, { ...header, file });
    }
  }
  return [...found.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** A path the person typed: "~/file", a full path, or a name in the usual folders. */
export function typedPath(text: string, folders: readonly string[], person: string = homedir()): string {
  const clean = text.trim().replace(/^["']|["']$/g, "");
  if (clean.startsWith("~/")) return join(person, clean.slice(2));
  if (isAbsolute(clean)) return resolve(clean);
  return folders.map((folder) => join(folder, clean)).find((file) => statSync(file, { throwIfNoEntry: false })?.isFile()) ?? join(person, clean);
}

export const fileDigest = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/** What is known of this wallet's newest backup, or null: there is none that counts. */
export function readBackupNote(home: Home): BackupNote | null {
  try {
    const note = readWhole<BackupNote>(home.path("backups", NOTE));
    if (note?.v !== 1 || typeof note.file !== "string" || !/^[A-Z]{4}$/.test(note.mark) || note.owner !== home.config()?.owner) return null;
    // Nobody says in a chat that it is on another device, only one that came back was. Older versions noted it as soon as it was made.
    const confirmedAt = note.services !== null && decidedInChat(home.paths) ? null : note.confirmedAt;
    // A file that was only here and is gone is no backup.
    return confirmedAt === null && !existsSync(note.file) ? null : { ...note, confirmedAt };
  } catch {
    // A damaged note means: ask for a new backup.
    return null;
  }
}

export function writeBackupNote(home: Home, note: BackupNote): void {
  writeWhole(home.path("backups", NOTE), `${JSON.stringify(note)}\n`);
}

/** The file came from another device and its code is known, so it counts as a backup already. */
export function noteRestored(home: Home, now: number, file: string, log: (line: string) => void): void {
  const header = readBackupHeader(file);
  if (header === null) return;
  const mark = markOf(file) ?? newBackupName(now).mark;
  try {
    writeBackupNote(home, { v: 1, owner: header.main, file, mark, madeAt: header.createdAt, sha256: fileDigest(file), services: null, confirmedAt: now });
  } catch (error) {
    log(`The restored backup could not be noted: ${String(error)}`);
  }
}

/** Services a backup has to hold: everything that was ever offered under this wallet. */
export const servicesOf = (agents: readonly Pick<AgentView, "earn">[]): string[] =>
  agents.flatMap((agent) => agent.earn.offers.map((offer) => offer.id)).sort();

export type BackupNeed = "none" | "unconfirmed" | "older" | "good";

/** How well the money would survive the loss of this computer now. */
export function backupNeed(note: BackupNote | null, view: Pick<WalletOverview, "backup" | "agents"> | null): BackupNeed {
  if (note === null) return "none";
  // The wallet service knows its keys: a wallet made since is not in the file.
  if (view !== null && (!view.backup.upToDate || (note.services !== null && servicesOf(view.agents).some((id) => !note.services!.includes(id))))) return "older";
  return note.confirmedAt === null ? "unconfirmed" : "good";
}

export const BACKUP_WORDS: Readonly<Record<BackupNeed, string>> = Object.freeze({
  none: "No backup yet. If this computer is deleted, the money is gone.",
  unconfirmed: "Your backup is still only on this computer. Get it onto your phone.",
  older: "Your backup is older than your newest service or wallet. Make a new one.",
  good: "Your backup is up to date and on another device.",
});

export const backupFileName = (note: BackupNote): string => basename(note.file);
