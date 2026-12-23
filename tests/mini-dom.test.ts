import { expect, it, vi } from "vitest";
import { MiniDocument, MiniEvent, MiniWindow } from "./helpers/mini-dom.js";

it("hands normal events of the app to the listeners of the test window", () => {
  const window = new MiniWindow(new MiniDocument());
  const heard = vi.fn((event: MiniEvent & { detail?: unknown }) => [event.type, event.target === window, event.detail]);
  window.addEventListener("agenc:one", heard);
  expect(window.dispatchEvent(new Event("agenc:one"))).toBe(true);
  expect(window.dispatchEvent(new CustomEvent("agenc:one", { detail: { sessionId: "s1" } }))).toBe(true);
  expect(window.dispatchEvent(new MiniEvent("agenc:one"))).toBe(true);
  expect(heard.mock.results.map(result => result.value)).toEqual([
    ["agenc:one", true, undefined], ["agenc:one", true, { sessionId: "s1" }], ["agenc:one", true, undefined],
  ]);
});
