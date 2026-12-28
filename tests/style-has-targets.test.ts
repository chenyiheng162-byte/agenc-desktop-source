import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const renderer = resolve(__dirname, "../src/renderer");

/** Splits at top level only: never inside parentheses or brackets. */
function split(text: string, at: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && at.test(char)) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [...parts, text.slice(from)].map(part => part.trim()).filter(Boolean);
}

/** A class, an id or an attribute says which elements are meant. A bare `*`, `:not()` or tag does not. */
function named(compound: string): boolean {
  const lists = [...compound.matchAll(/:(?:is|where)\(((?:[^()]|\([^()]*\))*)\)/g)].map(match => match[1]!);
  const rest = compound.replace(/:(?:is|where|not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "");
  return /[.#[]/.test(rest) || lists.some(list => split(list, /,/).every(named));
}

function unnamed(css: string): string[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g);
  return [...rules].flatMap(([, list]) => list!.trim().startsWith("@") ? [] : split(list!, /,/))
    .filter(selector => selector.includes(":has("))
    .filter(selector => {
      const target = split(selector, /[\s>+~]/).at(-1)!;
      return !target.includes(":has(") && !named(target);
    })
    .map(selector => selector.replace(/\s+/g, " "));
}

it("tells a named target from one that could be any element", () => {
  const css = `
    .row:has(> .form) > :not(.form, details) { margin: 0; }
    .tab:has(.count) svg { color: red; }
    .row:has(> .form) > * { margin: 0; }
    .row:has(> .form) > :is(.field, button) { margin: 0; }
    .row:has(> .form) > :is(.field, [data-kind]) { margin: 0; }
    .row:has(> .form) .field:not(:first-child), .row > :has(+ .form) { margin: 0; }
    .row:has(.form) { margin: 0; }
  `;
  expect(unnamed(css)).toEqual([
    ".row:has(> .form) > :not(.form, details)", ".tab:has(.count) svg", ".row:has(> .form) > *",
    ".row:has(> .form) > :is(.field, button)",
  ]);
});

/*
 * Chromium keeps one shared list of what the page's :has() rules change. A single rule whose target could be any
 * element turns that list into "everything": each word of a streamed answer then styled the whole chat again
 * (300 turns: 2.0 of 2.8 s of the window's work). See scripts/stream-benchmark, STREAM_HISTORY=1.
 */
it("names what every :has() rule changes", () => {
  const files = readdirSync(renderer, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".css"));
  expect(files.length).toBeGreaterThan(10);
  const found = files.flatMap(file => unnamed(readFileSync(join(renderer, file), "utf8")).map(selector => `${file}: ${selector}`));
  expect(found).toEqual([]);
});
