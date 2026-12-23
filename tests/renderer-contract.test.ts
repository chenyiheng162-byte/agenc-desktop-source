import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DESKTOP_CHART_GUIDANCE } from "../src/main/desktopTools.js";
import { parseChartSpec } from "../src/renderer/src/chartSpec.js";
import { parseRichChart } from "../src/renderer/src/richChart.js";
import { DESKTOP_RICH_RENDERER_CLIENT } from "../src/shared/rendererContract.js";

describe("Desktop renderer capability ingress", () => {
  it("uses the exact versioned Core capability", () => {
    expect(DESKTOP_RICH_RENDERER_CLIENT).toBe("agenc-desktop-rich-v1");
  });

  it("advertises the fixed capability in both fresh sessions and canonical cold resumes", () => {
    const source = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    const environments = [...source.matchAll(/const envOverrides: Record<string, string> = \{([\s\S]*?)\n    \};/g)].map((match) => match[1]);
    expect(environments).toHaveLength(2);
    for (const environment of environments) {
      expect(environment).toContain("AGENC_AGENT_SDK_CLIENT_APP: DESKTOP_RICH_RENDERER_CLIENT");
      expect(environment).not.toContain("AGENC_AGENT_SDK_CLIENT_APP: process.env");
    }
    expect(source).toContain("resumeSessionId: resumeId");
    expect(source).toContain("deferInitialTurn: true");
    expect(source).not.toMatch(/instructions:\s*DESKTOP_RICH_RENDERER_CLIENT/);
  });
});

it("tells a chat only the chart examples and number formats it can draw", () => {
  const examples = [...DESKTOP_CHART_GUIDANCE.matchAll(/```chart\n(.*?)\n```/gs)].map((match) => match[1]!);
  expect(examples).toHaveLength(4);
  for (const example of examples) {
    expect((JSON.parse(example).kind === "timeseries" ? parseChartSpec(example) : parseRichChart(example)).ok, example).toBe(true);
  }
  // "number|percent|currency|unit" read as a word to write, and a chart with "format":"currency" is refused.
  const formats = [...DESKTOP_CHART_GUIDANCE.matchAll(/\{"style":[^}]*\}/g)].map((match) => JSON.parse(match[0]) as { readonly style: string });
  expect(formats.map((format) => format.style)).toEqual(["number", "percent", "currency", "unit"]);
  const drawn = (format: unknown) => parseRichChart(JSON.stringify({ version: 1, kind: "category", title: "Totals", categories: ["Jan"],
    format, series: [{ type: "bar", name: "Total", format, data: [120] }] })).ok;
  for (const format of formats) {
    expect(drawn(format), format.style).toBe(true);
    expect(drawn(format.style), format.style).toBe(false);
  }
});
