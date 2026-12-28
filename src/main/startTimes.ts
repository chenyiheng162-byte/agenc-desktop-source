/** Only fixed field names and elapsed milliseconds ever reach the log. */
export function createStartTimes(now: () => number, write: (line: string) => void, origin: number) {
  const values: Record<string, number | null> = {
    mainLoaded: null, electronReady: null, handlersRegistered: null, coreStart: null,
    signatureDone: null, coreAnswered: null, ready: null, windowCreated: null,
    windowShown: null, firstPaint: null, textUsable: null,
  };
  let written = false;
  function finish(): void {
    if (written) return;
    written = true;
    write("AGENC_START_TIMES " + JSON.stringify(values));
  }
  function mark(name: string, ms = now()): void {
    if (written || values[name] !== null) return;
    values[name] = Math.round(ms);
    if (!Object.values(values).includes(null)) finish();
  }
  function renderer(name: unknown, timestamp: unknown): void {
    if (name !== "firstPaint" && name !== "textUsable") return;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp < origin) return;
    // Chromium's time origin differs from the main process's. Use the event
    // time so a busy main thread cannot add IPC latency to first paint.
    mark(name, Math.min(now(), timestamp - origin));
  }
  return { mark, renderer, finish };
}

const elapsed = () => process.uptime() * 1000;
export const startTimes = process.env.AGENC_START_TIMES === "1"
  ? createStartTimes(elapsed, line => console.log(line), Date.now() - elapsed())
  : undefined;
