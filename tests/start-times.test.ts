import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("does no timing unless explicitly enabled", async () => {
  vi.stubEnv("AGENC_START_TIMES", "0");
  expect((await import("../src/main/startTimes.js")).startTimes).toBeUndefined();
});

it("prints one fixed record in process milliseconds, even with late paint and duplicate events", async () => {
  vi.stubEnv("AGENC_START_TIMES", "1");
  const { startTimes, createStartTimes } = await import("../src/main/startTimes.js");
  expect(startTimes).toBeDefined();
  const lines: string[] = [];
  let ms = 10;
  const times = createStartTimes(() => ms++, line => lines.push(line), 1000);
  times.mark("mainLoaded");
  times.mark("signatureDone");
  times.mark("electronReady");
  times.mark("handlersRegistered");
  times.mark("coreStart");
  times.mark("windowCreated");
  times.mark("windowShown");
  times.mark("coreAnswered");
  times.mark("ready");
  times.renderer("private input", 1001);
  times.renderer("firstPaint", NaN);
  times.renderer("textUsable", 1018);
  expect(lines).toEqual([]);
  times.renderer("firstPaint", 1015.6);
  times.mark("ready");
  times.finish();
  expect(lines).toEqual(['AGENC_START_TIMES {"mainLoaded":10,"electronReady":12,"handlersRegistered":13,"coreStart":14,"signatureDone":11,"coreAnswered":17,"ready":18,"windowCreated":15,"windowShown":16,"firstPaint":16,"textUsable":18}']);
});

it("does not count a covered, disabled or hidden composer", async () => {
  const { composerUsable } = await import("../src/renderer/src/startTimes.js");
  const field = {
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 20, height: 20 }),
  };
  let curtain = true;
  let hit = false;
  vi.stubGlobal("document", {
    querySelector: (selector: string) => selector === '.startup-loading[aria-busy="true"]' ? curtain : field,
    elementFromPoint: () => hit ? field : null,
  });
  expect(composerUsable(false)).toBe(false);
  hit = true;
  expect(composerUsable(true)).toBe(false);
  curtain = false;
  expect(composerUsable(false)).toBe(false);
  hit = false;
  expect(composerUsable(true)).toBe(false);
  hit = true;
  expect(composerUsable(true)).toBe(true);
  Object.assign(field, { disabled: true });
  expect(composerUsable(true)).toBe(false);
  Object.assign(field, { disabled: false, readOnly: true });
  expect(composerUsable(true)).toBe(false);
});
