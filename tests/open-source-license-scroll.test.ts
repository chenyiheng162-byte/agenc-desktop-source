import { act, createElement, Fragment } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import license from "../src/renderer/src/notices/lightweight-charts-LICENSE.txt?raw";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
const onClose = vi.fn();

beforeEach(async () => {
  onClose.mockReset();
  dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { OpenSourceNoticesDialog } = await import("../src/renderer/src/components/InfoDialogs.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
  // Two copies, to show that the region ids do not collide.
  await act(async () => root.render(createElement(Fragment, null,
    createElement(OpenSourceNoticesDialog, { onClose }),
    createElement(OpenSourceNoticesDialog, { onClose }))));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const all = (selector: string) => dom.document.querySelectorAll(selector);
const regions = () => all('[role="region"]');
const tag = (element: MiniElement) => element.localName;

describe("open source license scrolling region", () => {
  it("makes each license a focusable region named by its own summary", () => {
    expect(regions()).toHaveLength(2);
    const ids = regions().map(region => {
      expect(tag(region)).toBe("pre");
      expect(region.getAttribute("tabindex")).toBe("0");
      const id = region.getAttribute("aria-labelledby")!;
      const summary = region.parentElement!.querySelector("summary")!;
      expect(summary.getAttribute("id")).toBe(id);
      expect(summary.textContent).toBe("Apache 2.0 license");
      expect(all(`[id="${id}"]`)).toHaveLength(1);
      return id;
    });
    expect(new Set(ids).size).toBe(2);
  });

  // mini-dom has no layout or Tab handling: the browser skips what a closed <details> hides,
  // so these check the structure that relies on.
  it("keeps the region inside a details that starts collapsed, with no other tab stop added", () => {
    for (const region of regions()) {
      const details = region.parentElement!;
      expect(tag(details)).toBe("details");
      expect(details.hasAttribute("open")).toBe(false);
      expect(tag(details.childNodes[0] as MiniElement)).toBe("summary");
    }
    expect(all("[tabindex]")).toHaveLength(2);
    expect(all("[autofocus]")).toHaveLength(0);
  });

  it("keeps the license text, attribution and link", () => {
    for (const region of regions()) expect(region.textContent).toBe(license);
    const link = all("a")[0]!;
    expect(link.getAttribute("href")).toBe("https://www.tradingview.com/");
    expect(link.textContent).toBe("TradingView");
    expect(dom.document.body.textContent).toContain("Copyright (с) 2025 TradingView, Inc.");
  });

  it("starts on Close and closes on Escape from Close or the expanded region", async () => {
    // Each dialog focuses its own Close, so the later one holds focus.
    const close = all("button")[1]!;
    expect(dom.document.activeElement).toBe(close);
    expect(close.textContent).toBe("Close");

    const escape = () => act(async () => {
      (dom.document.activeElement as MiniElement).dispatchEvent(new MiniEvent("keydown", { key: "Escape" }));
    });
    await escape();
    expect(onClose).toHaveBeenCalledTimes(2);

    onClose.mockReset();
    const region = regions()[1]!;
    region.parentElement!.setAttribute("open", "");
    region.focus();
    expect(dom.document.activeElement).toBe(region);
    await escape();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
