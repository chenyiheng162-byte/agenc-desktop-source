// The app hides scroll bars until the pointer is there. A box with another person's words keeps its bar in sight, so a
// text that goes on below what fits shows it. (Seen in both themes in a headless browser with these styles.)
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const rules = (file: string) => [...readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selectors: selector!.split(",").map(one => one.trim()), body: body! }));

it("keeps the scroll bar of a box with another person's words in sight", () => {
  const market = rules("src/renderer/market.css");
  for (const box of [".market-request", ".market-delivery"]) {
    const own = market.filter(rule => rule.selectors.includes(box));
    expect(own.some(rule => /overflow:\s*auto/.test(rule.body))).toBe(true);
    const colour = own.map(rule => /scrollbar-color:\s*([^;]+)/.exec(rule.body)?.[1]).find(Boolean);
    expect(colour).toMatch(/^rgba\(\d+, \d+, \d+, 0\.[4-9]\d*\) transparent/);
  }
  // Without it, the bar is as invisible as every other one.
  expect(rules("src/renderer/styles.css").some(rule => rule.selectors.includes("*") && /scrollbar-color:\s*transparent transparent/.test(rule.body))).toBe(true);
});
