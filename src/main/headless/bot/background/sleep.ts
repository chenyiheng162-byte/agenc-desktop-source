/**
 * A Grok computer sleeps when nobody uses it. A timer that comes much too late, or a clock that ran away from the other
 * one, is how a program notices. Nothing that was quoted or timed before may be used after it.
 */
export interface Clocks { wall(): number; steady(): number }
const machine: Clocks = { wall: () => Date.now(), steady: () => performance.now() };

export function watchSleep(woke: (gapMs: number) => void, { everyMs = 5_000, gapMs = 20_000, clocks = machine } = {}): () => void {
  let wall = clocks.wall();
  let steady = clocks.steady();
  const timer = setInterval(() => {
    const now = clocks.wall(), ran = clocks.steady();
    const passed = now - wall;
    // Suspended: the steady clock stands still. Stopped: both ran on, but nobody looked. Set by hand: only the wall clock moved.
    const gap = Math.max(passed, ran - steady) - everyMs;
    const moved = Math.abs(passed - (ran - steady));
    wall = now;
    steady = ran;
    if (gap > gapMs || moved > gapMs) woke(Math.round(Math.max(gap, moved)));
  }, everyMs);
  return () => clearInterval(timer);
}
