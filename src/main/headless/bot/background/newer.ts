/**
 * Whether a newer AgenC is out. The background part looks at the release page about once a day, and the person hears of a
 * new version once, with the next answer in the chat. Only what the release key signed counts (package/release.ts).
 * Nothing is fetched beyond that: an update is a step of its own, and the person asks for it.
 */
import { compareVersions, isValidVersion } from "../../../updateManifest.js";
import type { NoticeBook } from "../contract.js";
import { readRelease, type Feed } from "../package/release.js";
import { readWhole, writeWhole } from "../store/lines.js";

/** So long after a start or a wake-up this computer has other things to do. It falls asleep about a minute after the last answer, so longer would be never. */
const QUIET_MS = 45_000;
/** A beat that comes so much later than the one before comes after a sleep. */
const GAP_MS = 20_000;
const ANSWER_MS = 10_000;
const HOUR_MS = 3_600_000;

/** `at`: when the last look began. `newer`: the version that the person was told of. */
interface Look { at: number; good: boolean; newer?: string }
const idOf = (version: string) => `newer:${version}`;

function kept(file: string): Look {
  try {
    const last = readWhole<Look>(file);
    if (last && Number.isFinite(last.at) && (last.newer === undefined || isValidVersion(last.newer))) return last;
  } catch { /* It looks again, and the notices know what was told. */ }
  return { at: 0, good: false };
}

export function watchReleases({ feed, file, version, notices, now, log, signal }: {
  /** Null in a private version: it never looks and says nothing. */
  feed: Feed | null;
  file: string;
  /** The one that runs. */
  version: string;
  notices: NoticeBook; now(): number; log(line: string): void;
  /** The end of the background part. */
  signal: AbortSignal;
}) {
  let last = kept(file), beaten = now(), awake = beaten, calls = 0, looking: AbortController | null = null;
  const newer = (): string | undefined => feed && last.newer && compareVersions(last.newer, version) > 0 ? last.newer : undefined;
  // It came here before anybody was told of it.
  if (last.newer && !newer()) notices.shown([idOf(last.newer)]);

  function keep(next: Look): void {
    last = next;
    try { writeWhole(file, JSON.stringify(next) + "\n"); } catch (error) { log(`${file}: ${(error as Error).message}`); }
  }

  return {
    /** The version that is out, as long as it is newer than this one. */
    newer,
    /** Somebody waits for an answer while this runs, so nobody looks. A look that is under way ends and comes later. */
    async during<T>(call: () => Promise<T>): Promise<T> {
      calls++;
      looking?.abort();
      try { return await call(); } finally { calls--; }
    },
    /** Every few seconds while this computer is awake. */
    async beat(): Promise<void> {
      const at = now();
      if (Math.abs(at - beaten) > GAP_MS) awake = at;
      beaten = at;
      if (!feed || looking || calls || at - awake < QUIET_MS) return;
      // A look that lies ahead was noted while the clock was wrong.
      if (at >= last.at && at - last.at < (last.good ? 24 * HOUR_MS : HOUR_MS)) return;
      looking = new AbortController();
      const over = AbortSignal.any([looking.signal, signal]);
      try {
        const found = (await readRelease(feed, undefined, AbortSignal.any([over, AbortSignal.timeout(ANSWER_MS)]))).version;
        if (over.aborted) return;
        const higher = compareVersions(found, version) > 0;
        // The newest one is enough for somebody who has not heard of the one before.
        if (last.newer && last.newer !== found) notices.shown([idOf(last.newer)]);
        if (higher) notices.add({ id: idOf(found), kind: "attention", text: `AgenC ${found} is out. To get it, write "Update AgenC."` });
        keep({ at, good: true, ...(higher && { newer: found }) });
      } catch (error) {
        if (over.aborted) return;
        keep({ ...last, at, good: false });
        log(`looking for a newer version: ${(error as Error).message}`);
      } finally { looking = null; }
    },
  };
}
