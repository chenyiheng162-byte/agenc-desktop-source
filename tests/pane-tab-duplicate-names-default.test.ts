/** With the timeline switch off, repeated tabs still get close buttons that say which one they are. */
import { act, createElement, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor() {
      const stub: unknown = new Proxy(function () {}, { get: (_, key) => key === "then" ? undefined : stub, apply: () => stub });
      return stub as object;
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

import { BrowserPane } from "../src/renderer/src/components/BrowserPane.js";
import { TerminalPane } from "../src/renderer/src/components/TerminalPane.js";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => { await unmount?.(); unmount = undefined; vi.unstubAllGlobals(); });

async function mount<P extends object>(component: ComponentType<P>, props: P, agenc: object) {
  const { document, window } = installMiniDom();
  // The panes look these up; the mini DOM has neither.
  Object.assign(document, { getElementById: () => null });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  const off = () => () => {};
  Object.assign(window, {
    agenc: new Proxy(agenc, { get: (target, key) => Reflect.get(target, key) ?? (String(key).startsWith("on") ? off : async () => ({ ok: true })) }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  unmount = () => act(async () => root.unmount());
  const draw = (next: P) => act(async () => root.render(createElement(component, next)));
  await draw(props);
  const closers = () => document.querySelectorAll(".browser-tab-x");
  return { draw, closers, names: () => closers().map(node => node.getAttribute("aria-label")) };
}

const pane = { wide: false, onToggleWide: () => {}, onClose: () => {} };

describe("pane tab close names with the timeline switch off", () => {
  it("numbers repeated browser tabs, leaves a unique one, and closes the second", async () => {
    const tabs = ["a", "b", "c"].map(id => ({ id, title: id === "b" ? "Logs" : "Docs", url: `https://example.test/${id}`, loading: false }));
    const browserCloseTab = vi.fn(async () => {});
    const state = { visible: false, tabs, activeTabId: "a", url: "https://example.test/a" };
    const view = await mount(BrowserPane, { ...pane, pulse: 0, state } as unknown as Parameters<typeof BrowserPane>[0], { browserCloseTab });
    expect(view.names()).toEqual(["Close Docs (tab 1)", null, "Close Docs (tab 3)"]);
    expect(view.closers().map(node => node.getAttribute("title"))).toEqual(["Close tab", "Close tab", "Close tab"]);
    await act(async () => { view.closers()[2]!.dispatchEvent(new MiniEvent("click")); });
    expect(browserCloseTab.mock.calls).toEqual([["c"]]);
  });

  it("renumbers browser close buttons after a rename and a removal, without repeating a label", async () => {
    const props = (titles: string[]) => {
      const tabs = titles.map((title, index) => ({ id: String(index), title, url: `https://example.test/${index}`, loading: false }));
      return { ...pane, pulse: 0, state: { visible: false, tabs, activeTabId: "0", url: "https://example.test/0" } } as unknown as Parameters<typeof BrowserPane>[0];
    };
    const view = await mount(BrowserPane, props(["Docs", "Logs", "Docs (tab 1)"]), {});
    expect(view.names()).toEqual([null, null, null]);
    await view.draw(props(["Docs", "Docs", "Docs (tab 1)"]));
    expect(view.names()).toEqual(["Close Docs (tab 1) (tab 1)", "Close Docs (tab 2)", null]);
    await view.draw(props(["Logs", "Docs", "Docs"]));
    expect(view.names()).toEqual([null, "Close Docs (tab 2)", "Close Docs (tab 3)"]);
    await view.draw(props(["Docs", "Docs"]));
    expect(view.names()).toEqual(["Close Docs (tab 1)", "Close Docs (tab 2)"]);
  });

  it("numbers repeated terminals and leaves a unique one", async () => {
    const terminalList = async () => ["a", "b", "c"].map(id => ({ id, windowId: 1, ownerSessionId: "s", cwd: "/project", state: "idle", cursor: 0, title: id === "b" ? "logs" : "npm test" }));
    const view = await mount(TerminalPane, { ...pane, cwd: "/project" }, { terminalList });
    expect(view.names()).toEqual(["Close npm test (tab 1)", null, "Close npm test (tab 3)"]);
  });
});
