/**
 * The installed versions on disk. Each change is one rename, so a computer that stops in between
 * still has a complete version in use. A folder is only deleted when the installer's mark is in it.
 */
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync,
  renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compareVersions, isValidVersion } from "../../../updateManifest.js";
import { LAUNCHER, MARKER, verifyPackage } from "./packageTree.js";
import type { Places } from "./places.js";

const LOCK = "lock.sqlite";
/** Only there while the version changes or goes. Until then the command starts nothing by itself (packaging/bot/agenc-market). */
export const CHANGE_NOTE = "change.json";
/** Unfinished downloads, copies on their way out and half-made links. Their names never look like a version. */
const LEFTOVER = /^\.(?:download|replaced)[.-]|\.next$/;
const LEFTOVER_AGE_MS = 60 * 60_000;

const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** One install, update or removal at a time. The system releases the lock when the program ends, however it ends. */
export function lockPrograms(places: Places): () => void {
  mkdirSync(places.programs, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(places.programs, LOCK));
  try {
    db.exec("PRAGMA busy_timeout=0");
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) {
      throw new Error("Another install, update or removal of AgenC is running. Try again when it is done.");
    }
    throw error;
  }
  return () => db.close();
}

/** The checksum of the archive a version came from, or null when the folder is not the installer's. */
export function ownedVersion(places: Pick<Places, "programs">, version: string): string | null {
  if (!isValidVersion(version)) return null;
  const folder = join(places.programs, version);
  const marker = join(folder, MARKER);
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return null;
  if (lstatSync(marker, { throwIfNoEntry: false })?.isFile() !== true) return null;
  const [name, digest, ...rest] = readFileSync(marker, "utf8").trim().split(" ");
  return name === version && /^[0-9a-f]{64}$/.test(digest ?? "") && rest.length === 0 ? digest! : null;
}

function linkedVersion(places: Pick<Places, "programs">, link: string): string | null {
  if (!isLink(link)) return null;
  const version = readlinkSync(link);
  return ownedVersion(places, version) === null ? null : version;
}
export const currentVersion = (places: Pick<Places, "programs" | "current">) => linkedVersion(places, places.current);
export const previousVersion = (places: Places) => linkedVersion(places, places.previous);

/** Why an installed version cannot be used as it is, or null when every file is there and unchanged. */
export function damage(places: Places, version: string): string | null {
  try {
    if (ownedVersion(places, version) === null) return "The installed copy has no mark of the installer.";
    return verifyPackage(join(places.programs, version)) === version ? null : "The installed copy is another version.";
  } catch (error) { return (error as Error).message; }
}

/**
 * Grok can replace the computer and bring the files back. A link may come back as a copy of what it led to. Such a copy
 * is ours when the installer's mark is in it, when it is the command itself, or the Node.js in our own folder.
 */
function copyOfLink(places: Places, path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info?.isDirectory()) return (path === places.current || path === places.previous) && existsSync(join(path, MARKER));
  if (info?.isFile() !== true) return false;
  return path === places.node || (path === places.command && readFileSync(path, "utf8").startsWith("#!/bin/sh\n# AgenC Market for Grok Bot."));
}

function replaceLink(places: Places, target: string, path: string): void {
  if (present(path) && !isLink(path)) {
    if (!copyOfLink(places, path)) throw new Error(`Something else is at ${path}. It was left alone.`);
    discard(places, path);
  }
  const next = `${path}.next`;
  rmSync(next, { force: true });
  symlinkSync(target, next);
  renameSync(next, path);
}

function dropLink(places: Places, path: string): void {
  if (isLink(path)) rmSync(path);
  else if (copyOfLink(places, path)) discard(places, path);
}

/** Bytes that were only cached could be empty after a sudden stop of the computer. */
function flush(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) flush(join(folder, entry.name));
    else {
      const fd = openSync(join(folder, entry.name), "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
  }
}

/** A folder is put aside in one step first. Half a version never lies where a whole one is expected. */
function discard(places: Places, folder: string): void {
  const aside = join(places.programs, `.replaced-${process.pid}-${basename(folder)}`);
  rmSync(aside, { recursive: true, force: true });
  renameSync(folder, aside);
  rmSync(aside, { recursive: true, force: true });
}

export function discardVersion(places: Places, version: string): void {
  if (ownedVersion(places, version) !== null) discard(places, join(places.programs, version));
}

/** Give a verified package its place under its version. The version in use does not change. */
export function placeVersion(places: Places, staged: string, digest: string): string {
  const version = verifyPackage(staged);
  const folder = join(places.programs, version);
  if (present(folder)) {
    const owned = ownedVersion(places, version);
    if (owned === null) throw new Error(`A different copy is at ${folder}. It was left alone.`);
    if (owned === digest && damage(places, version) === null) return version;
  }
  writeFileSync(join(staged, MARKER), `${version} ${digest}\n`, { mode: 0o600 });
  flush(staged);
  if (present(folder)) discard(places, folder);
  renameSync(staged, folder);
  return version;
}

/** The versions the two links name. */
export interface InUse {
  readonly current: string | null;
  readonly previous: string | null;
}
export const inUse = (places: Places): InUse => ({ current: currentVersion(places), previous: previousVersion(places) });

/** Use other installed versions from the next start on. Programs that already run keep their own files. */
export function useVersions(places: Places, { current, previous }: InUse): void {
  for (const version of [current, previous]) {
    if (version !== null && ownedVersion(places, version) === null) throw new Error(`AgenC ${version} is not installed.`);
  }
  if (previous !== null) replaceLink(places, previous, places.previous);
  else dropLink(places, places.previous);
  if (current !== null) replaceLink(places, current, places.current);
  else dropLink(places, places.current);
}

/** Whether the command leads to the version in use. */
export const commandLinked = (places: Places) =>
  isLink(places.command) && readlinkSync(places.command) === join(places.current, LAUNCHER) && isLink(places.node);

/** Refuse before anything is downloaded or changed when the command's name is taken by something else. */
export function assertCommandFree(places: Places): void {
  if (present(places.command) && !(isLink(places.command) && readlinkSync(places.command) === join(places.current, LAUNCHER)) && !copyOfLink(places, places.command)) {
    throw new Error(`Another command is at ${places.command}. It was left alone.`);
  }
}

export function linkCommand(places: Places, node: string): void {
  assertCommandFree(places);
  replaceLink(places, node, places.node);
  if (isLink(places.command)) return;
  mkdirSync(dirname(places.command), { recursive: true });
  replaceLink(places, join(places.current, LAUNCHER), places.command);
}

/** Keep the version in use and the one before it. */
export function dropOldVersions(places: Places): void {
  const { current, previous } = inUse(places);
  for (const version of installedVersions(places)) if (version !== current && version !== previous) discardVersion(places, version);
}

/**
 * What a stopped download left behind. One that still runs is younger, except when the computer slept in the middle:
 * `mine` is the folder this very install works with.
 */
export function dropLeftovers(places: Places, now = Date.now(), mine?: string): void {
  for (const name of readdirSync(places.programs)) {
    const path = join(places.programs, name);
    if (path !== mine && LEFTOVER.test(name) && now - lstatSync(path).mtimeMs > LEFTOVER_AGE_MS) rmSync(path, { recursive: true, force: true });
  }
}

export function installedVersions(places: Places): string[] {
  if (!existsSync(places.programs)) return [];
  return readdirSync(places.programs).filter(name => ownedVersion(places, name) !== null).sort(compareVersions);
}

/**
 * Delete the program and nothing else. Until the link of the version in use is gone, everything works as before. After
 * that nobody can start it, and the installer cleans up what a stop left. Returns what somebody else put into its folder.
 */
export function removePrograms(places: Places): string[] {
  if (!existsSync(places.programs)) return [];
  const { current } = inUse(places);
  for (const version of installedVersions(places)) if (version !== current) discardVersion(places, version);
  const command = isLink(places.command) && readlinkSync(places.command) === join(places.current, LAUNCHER) || copyOfLink(places, places.command);
  for (const link of [places.current, ...(command ? [places.command] : []), places.previous, places.node]) dropLink(places, link);
  if (current !== null) discardVersion(places, current);
  for (const name of readdirSync(places.programs)) {
    if (LEFTOVER.test(name) || name === CHANGE_NOTE || name === LOCK || name.startsWith(`${LOCK}-`)) rmSync(join(places.programs, name), { recursive: true, force: true });
  }
  const left = readdirSync(places.programs);
  if (left.length === 0) rmdirSync(places.programs);
  return left;
}
