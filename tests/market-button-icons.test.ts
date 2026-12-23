// Home puts three buttons side by side in 126px each. "Send money out" fills its button, and the icon in front of it
// gave way: 7px wide beside the 13px plus of "Add money" (measured in Chromium at 900px).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/renderer/market.css", import.meta.url), "utf8");

it("keeps an icon at its size in a full Market button", () => {
  expect(css).toMatch(/^\.market-button \{[^}]*display: inline-flex;/m);
  expect(css).toMatch(/^\.market-button > svg \{ flex: 0 0 auto; \}$/m);
});
