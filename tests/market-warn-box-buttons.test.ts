// "Accept turn-down" (0.1.39) is the first card with its buttons inside the amber box. In a job 198px wide the red one
// did not wrap and pushed the whole job out of the window, and its words were 3.0:1 on the tint in the dark theme.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/renderer/market.css", import.meta.url), "utf8");

it("wraps a long button inside the amber box and gives its red enough of the page's ink", () => {
  expect(css).toMatch(/^\.market-button \{[^}]*white-space: nowrap;/m);
  expect(css).toMatch(/^\.market-warn-box \.market-button \{ max-width: 100%; white-space: normal; \}$/m);
  const red = /^\.market-warn-box \.market-button-danger \{ color: color-mix\(in srgb, var\(--err\) (\d+)%, var\(--text\)\); \}$/m.exec(css);
  expect(Number(red?.[1])).toBeLessThanOrEqual(60);
});
