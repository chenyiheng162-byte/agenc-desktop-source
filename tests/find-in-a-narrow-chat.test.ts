// "Match case" and "Whole word" joined the find bar in 0.1.39 and took their room from the field. In a chat 252px wide
// the field was 17px wide, so the words being searched could not be seen (measured in Chromium at 520px).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/renderer/src/components/chatFind.css", import.meta.url), "utf8");

it("gives the field a line of its own where the bar is too narrow for all its buttons", () => {
  expect(css).toMatch(/^\.chat-find-host \{ container-type: inline-size; \}$/m);
  const narrow = /@container \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/.exec(css)!;
  // Everything beside the field takes 235px, so above this width at least 125px are left for the words.
  expect(Number(narrow[1])).toBeGreaterThanOrEqual(360);
  expect(narrow[2]).toMatch(/\.scoped-find \{ flex-wrap: wrap;/);
  expect(narrow[2]).toMatch(/\.scoped-find input \{ flex: 1 0 100%; \}/);
});
