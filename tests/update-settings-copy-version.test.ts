/** Settings > General > Updates copies the installed version, never the offered one, and says how that went. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { UpdateSettings } from "../src/renderer/src/components/UpdateSettings.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const available: AppUpdateState = {
  revision: 1, status: "available", currentVersion: "1.2.3-test.4", availableVersion: "9.8.7",
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: true, canInstall: false, installMode: "in-app", automaticChecks: true,
};

let dom: ReturnType<typeof installMiniDom>;
let stop: (() => void) | null = null;
const clipboardWrite = vi.fn<(text: string) => Promise<void>>();
const onCheck = vi.fn();
const onDownload = vi.fn();
const onInstall = vi.fn();
const onSetAutomaticChecks = vi.fn();
const checkForUpdates = vi.fn();

beforeEach(() => {
  dom = installMiniDom();
  clipboardWrite.mockReset().mockResolvedValue(undefined);
  for (const spy of [onCheck, onDownload, onInstall, onSetAutomaticChecks, checkForUpdates]) spy.mockReset();
  dom.window.agenc = { clipboardWrite, checkForUpdates };
});

afterEach(async () => {
  await act(async () => stop?.());
  stop = null;
  vi.unstubAllGlobals();
});

async function render(state: AppUpdateState | null, appVersion = "0.0.1-shell") {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  stop = () => root.unmount();
  const show = (next: AppUpdateState | null, fallback = appVersion) => act(async () => root.render(createElement(UpdateSettings, {
    state: next, busy: null, error: null, appVersion: fallback, hasActiveWork: false,
    onCheck, onDownload, onInstall, onSetAutomaticChecks,
  })));
  await show(state);
  const identity = () => box.querySelector(".app-updates-identity")!;
  return {
    box, show, identity,
    copy: () => box.querySelector("input")!,
    feedback: () => identity().querySelector('[role="status"]')!.textContent,
    buttons: () => box.querySelectorAll("button"),
  };
}

const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });

function noUpdateActions() {
  for (const spy of [onCheck, onDownload, onInstall, onSetAutomaticChecks, checkForUpdates]) expect(spy).not.toHaveBeenCalled();
}

describe("copying the installed version from Updates", () => {
  it("puts a keyboard button beside the installed version", async () => {
    const view = await render(available);
    const copy = view.copy();
    // A native button input: Tab reaches it, Enter and Space press it, and its value is its name.
    expect(copy.tagName).toBe("INPUT");
    // React sets these two as properties.
    expect(copy).toMatchObject({ type: "button", value: "Copy version" });
    expect(copy.getAttribute("tabindex")).toBeNull();
    expect(copy.hasAttribute("disabled")).toBe(false);
    expect(copy.parentElement).toBe(view.identity());
    expect(view.identity().childNodes.indexOf(copy)).toBe(2);
    expect(view.identity().childNodes[1]!.textContent).toBe("v1.2.3-test.4");
    expect(view.feedback()).toBe("");
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it("copies the installed version and not the available one", async () => {
    const view = await render(available);
    view.copy().focus();
    await click(view.copy());
    expect(clipboardWrite.mock.calls).toEqual([["1.2.3-test.4"]]);
    expect(view.feedback()).toBe("Version copied");
    expect(dom.document.activeElement).toBe(view.copy());
    noUpdateActions();
  });

  it("copies the app version while there is no update state", async () => {
    const view = await render(null, "0.0.1-shell");
    await click(view.copy());
    expect(clipboardWrite.mock.calls).toEqual([["0.0.1-shell"]]);
    expect(view.feedback()).toBe("Version copied");
    noUpdateActions();
  });

  it("drops the success line once another version is shown", async () => {
    const view = await render(null, "0.0.1-shell");
    await click(view.copy());
    await view.show(available);
    expect(view.feedback()).toBe("");
  });

  it("says when the clipboard fails, and can be tried again", async () => {
    clipboardWrite.mockRejectedValueOnce(new Error("Write permission denied"));
    const view = await render(available);
    await click(view.copy());
    expect(view.feedback()).toBe("Could not copy the version");
    expect(view.box.textContent).not.toContain("Version copied");

    await click(view.copy());
    expect(view.feedback()).toBe("Version copied");
    noUpdateActions();
  });

  it("claims no success before the clipboard answers", async () => {
    let answer = () => {};
    clipboardWrite.mockImplementation(() => new Promise<void>(resolve => { answer = resolve; }));
    const view = await render(available);
    await click(view.copy());
    expect(view.feedback()).toBe("");
    await act(async () => answer());
    expect(view.feedback()).toBe("Version copied");
  });

  it("leaves the update controls as they were and starts no check", async () => {
    const view = await render(available);
    const controls = () => view.buttons().map(button =>
      [button.textContent, button.getAttribute("role"), button.hasAttribute("disabled")]);
    const before = controls();
    expect(before.map(([name]) => name)).toEqual(["Check for updates", "Download update", ""]);
    await click(view.copy());
    expect(controls()).toEqual(before);
    noUpdateActions();

    await click(view.buttons()[0]!);
    expect(onCheck).toHaveBeenCalledTimes(1);
    await click(view.buttons()[1]!);
    expect(onDownload).toHaveBeenCalledTimes(1);
  });
});
