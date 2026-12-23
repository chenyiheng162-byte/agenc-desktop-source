/** The newest AgenC for Grok Bot, as the release key signed it. Nothing is unpacked before every check passed. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, statfsSync, writeSync } from "node:fs";
import { promisify } from "node:util";
import {
  decodeBase64Exact, parseUpdateManifest, verifyManifestSignature, type UpdateManifestFile,
} from "../../../updateManifest.js";

/** Lists one archive with its size and SHA-512, like the channel files of the Desktop packages. */
export const CHANNEL_FILE = "latest-grok-linux.yml";
const CHANNEL_MAX = 64 * 1024;
const SIGNATURE_MAX = 1024;
/** The archive has a few megabytes. Anything far larger is not it. */
const ARCHIVE_MAX = 256 * 1024 * 1024;
const SILENCE_MS = 60_000;
const MAX_HOPS = 5;

export interface Feed {
  /** The public release page, without a slash at the end. */
  readonly releases: string;
  /** The raw Ed25519 release key in base64. */
  readonly signingPublicKey: string;
}

export interface Release {
  readonly version: string;
  readonly file: UpdateManifestFile;
}

export const archiveName = (version: string) => `AgenC-Grok-${version}.tar.gz`;

/** Read one address in pieces. Every redirect has to stay on the feed's protocol, which is HTTPS in a release. `end`: gives it up. */
async function read(feed: Feed, address: string, limit: number, take: (chunk: Uint8Array) => void, end?: AbortSignal): Promise<void> {
  const protocol = new URL(feed.releases).protocol;
  const control = new AbortController(), signal = end ? AbortSignal.any([control.signal, end]) : control.signal;
  let silence = setTimeout(() => control.abort(), SILENCE_MS);
  try {
    let url = new URL(address);
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      if (url.protocol !== protocol) throw new Error("unsafe redirect");
      response = await fetch(url, { redirect: "manual", signal });
      const next = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || next === null) break;
      await response.body?.cancel();
      url = new URL(next, url);
      response = undefined;
    }
    if (response === undefined || response.status !== 200 || response.body === null) {
      throw new Error(response === undefined ? "too many redirects" : `HTTP ${response.status}`);
    }
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(silence);
      silence = setTimeout(() => control.abort(), SILENCE_MS);
      size += chunk.byteLength;
      if (size > limit) throw new Error("larger than announced");
      take(chunk);
    }
  } finally {
    clearTimeout(silence);
    control.abort();
  }
}

async function readSmall(feed: Feed, address: string, limit: number, end?: AbortSignal): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  await read(feed, address, limit, chunk => parts.push(chunk), end);
  return Buffer.concat(parts);
}

/** The signed description of the newest release, or of one named version. `end`: gives it up. */
export async function readRelease(feed: Feed, version?: string, end?: AbortSignal): Promise<Release> {
  const folder = `${feed.releases}/${version === undefined ? "latest/download" : `download/v${version}`}`;
  let channel: Buffer, signature: Buffer;
  try {
    channel = await readSmall(feed, `${folder}/${CHANNEL_FILE}`, CHANNEL_MAX, end);
    signature = await readSmall(feed, `${folder}/${CHANNEL_FILE}.sig`, SIGNATURE_MAX, end);
  } catch (error) {
    if (version === undefined && (error as Error).message === "HTTP 404") throw new Error("The newest AgenC release has no package for Grok Bot. Try again later.");
    throw new Error(`The release page could not be read (${reason(error)}). Check the connection and try again.`);
  }
  let signed = false;
  try {
    signed = verifyManifestSignature(CHANNEL_FILE, channel, decodeBase64Exact(signature.toString("utf8"), 64),
      decodeBase64Exact(feed.signingPublicKey, 32));
  } catch { /* Not a signature at all. */ }
  if (!signed) throw new Error("The release is not signed with the AgenC release key.");
  const manifest = parseUpdateManifest(channel.toString("utf8"));
  const [file, ...others] = manifest.files;
  if (file === undefined || others.length > 0 || file.url !== archiveName(manifest.version) || file.size === null ||
      file.size > ARCHIVE_MAX || (version !== undefined && manifest.version !== version)) {
    throw new Error("The signed release does not describe AgenC for Grok Bot.");
  }
  return { version: manifest.version, file };
}

/** An unpacked copy is several times larger than its archive, and the version before it stays. */
export function assertSpace(folder: string, archiveBytes: number): void {
  const { bavail, bsize } = statfsSync(folder);
  const needed = archiveBytes * 8 + 32 * 1024 * 1024;
  if (bavail * bsize < needed) {
    throw new Error(`The disk is nearly full. AgenC needs ${Math.ceil(needed / 1024 / 1024)} MB of free space.`);
  }
}

/** Save the archive and compare it with the signed size and SHA-512. Returns its SHA-256. */
export async function downloadArchive(feed: Feed, release: Release, to: string): Promise<string> {
  const { url, size, sha512 } = release.file;
  const long = createHash("sha512"), short = createHash("sha256");
  let bytes = 0;
  const fd = openSync(to, "wx", 0o600);
  try {
    await read(feed, `${feed.releases}/download/v${release.version}/${url}`, size!, chunk => {
      long.update(chunk);
      short.update(chunk);
      for (let at = 0; at < chunk.byteLength;) at += writeSync(fd, chunk, at);
      bytes += chunk.byteLength;
    });
  } catch (error) {
    throw new Error(`The download stopped (${reason(error)}). Try again.`);
  } finally { closeSync(fd); }
  if (bytes !== size || long.digest("base64") !== sha512) throw new Error("The download is not the signed file. Try again.");
  return short.digest("hex");
}

/** The release builder writes plain files in one folder. Anything else is looked at before it is unpacked. */
const ROW = /^-[rwxsStT-]{9} +\S+ +\d+ +\S+ +\S+ agenc-market\/[^/]+(?:\/[^/]+)*$/;
// LC_ALL=C. macOS ships bsdtar, which prints a link count, two owner fields and a three-field date.
// Keep GNU tar's existing format on all systems. Both listings must describe a plain file below agenc-market.
const BSD_ROW = /^-[rwxsStT-]{9} +\d+ +\S+ +\S+ +\d+ +[A-Z][a-z]{2} +\d{1,2} +(?:\d{2}:\d{2}|\d{4}) agenc-market\/[^/]+(?:\/[^/]+)*$/;

export async function unpack(archive: string, into: string): Promise<void> {
  const tar = (...args: string[]) => promisify(execFile)("tar", args,
    { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  let rows: string[];
  try { rows = (await tar("-tvzf", archive)).stdout.trimEnd().split("\n"); }
  catch { throw new Error("The archive cannot be read. Nothing was changed."); }
  if (!rows.every(row => (ROW.test(row) || (process.platform === "darwin" && BSD_ROW.test(row))) && !/\/\.\.?(?:\/|$)/.test(row))) throw new Error("Unexpected file in the archive. Nothing was changed.");
  try { await tar("--no-same-owner", "--no-same-permissions", "-xzf", archive, "-C", into); }
  catch { throw new Error("The download could not be unpacked. Check the free space in your home folder."); }
}

/** Why a read failed, in words. Every network error that is not a silence is a connection that is not there. */
function reason(error: unknown): string {
  if (!(error instanceof Error)) return "no connection";
  const code = String((error.cause as { code?: unknown } | undefined)?.code ?? "");
  if (["AbortError", "TimeoutError"].includes(error.name) || /TIMEOUT|TIMEDOUT/.test(code)) return "no answer";
  if (error.name === "TypeError" || code !== "") return "no connection";
  return error.message;
}
