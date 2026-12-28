import { isWindowVisible } from "./windowVisibility.js";

/** The composer mounts behind setup, the startup blur or a dialog. Never focus it to test it. */
export function composerUsable(visible: boolean): boolean {
  if (!visible || document.querySelector('.startup-loading[aria-busy="true"]')) return false;
  const field = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!field || field.disabled || field.readOnly || !field.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const { left, top, width, height } = field.getBoundingClientRect();
  return document.elementFromPoint(left + width / 2, top + height / 2) === field;
}

export function observeStart(report: (name: "firstPaint" | "textUsable", timestamp: number) => void): void {
  const paint = new PerformanceObserver(list => {
    const first = list.getEntriesByName("first-paint")[0];
    if (!first) return;
    paint.disconnect();
    report("firstPaint", performance.timeOrigin + first.startTime);
  });
  paint.observe({ type: "paint", buffered: true });
  const check = () => {
    if (composerUsable(isWindowVisible())) report("textUsable", performance.timeOrigin + performance.now());
    else requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}
