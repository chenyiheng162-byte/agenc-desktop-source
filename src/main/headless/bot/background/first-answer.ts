/**
 * After a start and after a sleep somebody waits for an answer, and the connection to Solana answers one and a half requests a
 * second, one after another. What the background part does by itself would stand in the same line. So it begins once the first
 * answer is out, or when nobody came.
 */
/** Whoever wakes this computer writes to the bot, and the bot thinks for a few seconds before it asks here. */
export const NOBODY_CAME_MS = 10_000;
/** No call takes longer than this. */
const LONGEST_MS = 60_000;

export class FirstAnswer {
  #open = 0;
  #waiting: { over: Promise<void>; end: () => void } | null = null;

  constructor(private readonly life: AbortSignal) { life.addEventListener("abort", () => this.end(), { once: true }); }

  /** From now on the background waits. */
  begin(nobodyMs = NOBODY_CAME_MS): void {
    this.end();
    if (this.life.aborted) return;
    let resolve!: () => void;
    const over = new Promise<void>(done => { resolve = done; });
    const nobody = setTimeout(() => { if (this.#open === 0) end(); }, nobodyMs), longest = setTimeout(() => end(), LONGEST_MS);
    for (const timer of [nobody, longest]) timer.unref();
    const waiting = { over, end: () => { clearTimeout(nobody); clearTimeout(longest); if (this.#waiting === waiting) this.#waiting = null; resolve(); } };
    const end = waiting.end;
    this.#waiting = waiting;
  }
  end(): void { this.#waiting?.end(); }

  /** A call came. The answer to what it returns is the end of it. One that waits for work by itself holds nothing back. */
  came(waits: boolean): () => void {
    if (waits) { this.end(); return () => {}; }
    this.#open++;
    return () => { this.#open--; if (this.#open === 0) this.end(); };
  }
  /** The background goes on. */
  over(): Promise<void> { return this.#waiting?.over ?? Promise.resolve(); }
}
