/**
 * Two parts that load each other see only half of one another, and which half depends on who was loaded first. A join of two
 * good changes made such a pair once: a question's handler was still empty when the list of handlers was made, and no bot started.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = dirname(fileURLToPath(import.meta.url));
const parts = readdirSync(ROOT, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.includes("testing")).map(name => join(ROOT, name));
const TYPES_ONLY = /^\{(?:\s*type\s[^,}]+,?)+\s*\}$/;
/** What a part needs while it is loaded. Types are gone by then. */
const needs = (file: string): string[] => [...readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)([^;]*?)\s+from\s+"(\.[^"]+)\.js"/gm)]
  .filter(([, names]) => !TYPES_ONLY.test(names!)).map(([, , to]) => resolve(dirname(file), `${to}.ts`)).filter(to => parts.includes(to));

it("has no part that needs itself through others", () => {
  const circles: string[] = [], state = new Map<string, "open" | "done">();
  const walk = (file: string, way: readonly string[]): void => {
    if (state.get(file) === "done") return;
    if (state.get(file) === "open") return void circles.push([...way.slice(way.indexOf(file)), file].map(name => relative(ROOT, name)).join(" needs "));
    state.set(file, "open");
    for (const next of needs(file)) walk(next, [...way, file]);
    state.set(file, "done");
  };
  for (const file of parts) walk(file, []);
  expect(parts.length).toBeGreaterThan(100);
  expect(circles).toEqual([]);
});
