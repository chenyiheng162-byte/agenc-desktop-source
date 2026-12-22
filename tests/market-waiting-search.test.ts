/**
 * Searching "Waiting for you" by title (WaitingForYou.tsx): a long list has a
 * labeled field that filters every row title before "Show all" applies. It
 * only changes what is shown: it never runs a row's action.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import type { WaitingRow } from "../src/renderer/src/components/market/WaitingForYou.js";

let dom: MiniDom;
let render: (rows: readonly WaitingRow[]) => Promise<void>;
let unmount: () => Promise<void>;
let ran: string[];

beforeEach(async () => {
  dom = installMiniDom();
  ran = [];
  const { createRoot } = await import("react-dom/client");
  const { WaitingList } = await import("../src/renderer/src/components/market/WaitingForYou.js");
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  render = async (rows) => { await act(async () => root.render(createElement(WaitingList, { rows }))); };
  unmount = async () => { await act(async () => root.unmount()); };
});

afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

const run = (key: string, title: string): WaitingRow => ({
  key, title, meta: [`asked by ${key}`], note: null, action: { label: "Open job", run: () => ran.push(key) },
});
const review = (key: string, title: string): WaitingRow => ({
  key, title, meta: [], note: null, action: { label: "Review", details: createElement("p", null, `card of ${key}`) },
});

const LIST = [
  run("a", "Logo ideas"), run("b", "Garden haiku"), run("c", "Logo ideas"), run("d", "Price check (v2.0)?"),
  run("e", "Garden plan"), run("f", "Logo IDEAS"), run("g", "Price check v2x0"), run("h", "Logo ideas"),
];

const input = (): MiniElement | null => dom.document.querySelector("input");
const items = (): MiniElement[] => dom.document.querySelectorAll("li").filter((li) => !li.hasAttribute("hidden"));
/** Which rows are on screen, by the key each one carries in its second line. */
const keys = (): string[] => items().map((li) => li.textContent.match(/asked by (\w)/)![1]!);
const status = (): string => dom.document.querySelector('[role="status"]')?.textContent ?? "";
const count = (): string => dom.document.querySelector(".market-count")!.textContent;
const click = async (node: MiniElement): Promise<void> => { await act(async () => { node.dispatchEvent(new MiniEvent("click")); }); };
const press = (label: string): Promise<void> => click(buttonNamed(dom, label)!);
const type = async (value: string): Promise<void> => {
  const field = input()!;
  await act(async () => {
    field.focus();
    field.value = value;
    field.dispatchEvent(new MiniEvent("input"));
  });
};
const keyDown = async (key: string): Promise<MiniEvent> => {
  const event = new MiniEvent("keydown", { key });
  await act(async () => { input()!.dispatchEvent(event); });
  return event;
};

describe("searching what waits for the person", () => {
  it("has a labeled field on a long list only", async () => {
    await render(LIST.slice(0, 3));
    expect(input()).toBeNull();
    await render(LIST.slice(0, 4));
    expect(input()!.closest("label")!.textContent).toBe("Search titles");
    expect(status()).toBe("");
  });

  it("matches every title without regard to case, keeping order and duplicates, past the folded rows", async () => {
    await render(LIST);
    expect(keys()).toEqual(["a", "b", "c"]);
    await type("lOgO iDeAs");
    expect(keys()).toEqual(["a", "c", "f"]);
    expect(status()).toBe("Matches: 4 of 8");
    expect(count()).toBe("8");
    await press("Show all 4");
    expect(keys()).toEqual(["a", "c", "f", "h"]);
    await press("Show fewer");
    expect(keys()).toEqual(["a", "c", "f"]);
    await type("plan");
    expect(keys()).toEqual(["e"]);
    expect(buttonNamed(dom, "Show all 1")).toBeUndefined();
    expect(buttonNamed(dom, "Show fewer")).toBeUndefined();
  });

  it("reads punctuation literally", async () => {
    await render(LIST);
    await type("(v2.0)?");
    expect(keys()).toEqual(["d"]);
    await type("v2.0");
    expect(keys()).toEqual(["d"]);
    await type(".*");
    expect(keys()).toEqual([]);
    expect(status()).toBe("No titles match");
  });

  it("searches titles only", async () => {
    await render(LIST);
    await type("asked by");
    expect(keys()).toEqual([]);
  });

  it("says when nothing matches and keeps the real count", async () => {
    await render(LIST);
    await type("zebra");
    expect(items()).toHaveLength(0);
    expect(status()).toBe("No titles match");
    expect(count()).toBe("8");
    expect(buttonNamed(dom, "Show all 0")).toBeUndefined();
  });

  it("clears by button and by Escape, restoring the folded list and focusing the field", async () => {
    await render(LIST);
    expect(buttonNamed(dom, "Clear search")!.hasAttribute("disabled")).toBe(true);
    await type("garden");
    await press("Clear search");
    expect(input()!.value).toBe("");
    expect(dom.document.activeElement).toBe(input());
    expect(keys()).toEqual(["a", "b", "c"]);
    expect(status()).toBe("");
    expect(buttonNamed(dom, "Show all 8")).toBeDefined();
    await type("garden");
    expect((await keyDown("Escape")).defaultPrevented).toBe(true);
    expect(input()!.value).toBe("");
    expect(keys()).toEqual(["a", "b", "c"]);
    // With nothing to clear, Escape is left to whoever else wants it.
    expect((await keyDown("Escape")).defaultPrevented).toBe(false);
  });

  it("leaves Escape to an input method that is still composing", async () => {
    await render(LIST);
    await type("garden");
    const event = Object.assign(new MiniEvent("keydown", { key: "Escape" }), { isComposing: true });
    await act(async () => { input()!.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(input()!.value).toBe("garden");
  });

  it("keeps each row's own action and element, and filtering runs none", async () => {
    await render(LIST);
    const third = items()[2];
    await type("logo");
    expect(items()[1]).toBe(third);
    await press("Show all 4");
    await type("garden");
    await keyDown("Enter");
    await press("Clear search");
    expect(ran).toEqual([]);
    await type("garden plan");
    await press("Open job");
    expect(ran).toEqual(["e"]);
  });

  it("keeps an opened row's card through a search", async () => {
    await render([review("a", "Alpha"), review("b", "Beta"), review("c", "Gamma"), review("d", "Delta")]);
    await press("Review");
    const card = dom.document.querySelector(".market-wait-details")!;
    await type("beta");
    expect(items().map((li) => li.getAttribute("aria-label"))).toEqual(["Beta"]);
    expect(dom.document.querySelector(".market-wait-details")?.closest("li")?.hasAttribute("hidden")).toBe(true);
    await press("Clear search");
    expect(dom.document.querySelector(".market-wait-details")).toBe(card);
    expect(card.hasAttribute("hidden")).toBe(false);
    expect(items()).toHaveLength(3);
  });

  it("follows rows removed during a search and never strands an unseen filter", async () => {
    await render(LIST);
    await type("garden");
    await render(LIST.filter((row) => row.key !== "b"));
    expect(keys()).toEqual(["e"]);
    expect(status()).toBe("Matches: 1 of 7");
    expect(count()).toBe("7");
    // The last match leaves and the list is now short: the field and Clear stay.
    await render(LIST.slice(0, 1));
    expect(input()!.value).toBe("garden");
    expect(status()).toBe("No titles match");
    await press("Clear search");
    expect(keys()).toEqual(["a"]);
    expect(dom.document.activeElement).toBe(input());
    expect(ran).toEqual([]);
  });

  it("starts over after the queue empties", async () => {
    await render(LIST);
    await type("garden");
    await render([]);
    await render(LIST.slice(0, 2));
    expect(input()).toBeNull();
    expect(keys()).toEqual(["a", "b"]);
  });
});
