// The sheet is called "All keyboard shortcuts". 0.1.39 gave the sidebar arrow keys and F2, and F6 moves between the
// parts of a chat, but the sheet named none of them. It said the menu key opens a session's menu: only a project has one.
import { expect, it } from "vitest";
import { shortcutGroups } from "../src/renderer/src/keyboardShortcuts.js";

it("lists the keys of the sidebar and of a chat's parts, and gives the menu key to a project", () => {
  const choices = { shortcutNewSession: "", shortcutReconnect: "", shortcutModelPicker: "", modifiedSend: false };
  for (const platform of ["darwin", "linux"]) {
    const keys = new Map(shortcutGroups(choices, platform)[0]!.shortcuts.map(({ name, chords }) => [name, chords.map(chord => chord.join("+"))]));
    expect(keys.get("Move between the sidebar, chat and message box")).toEqual(["F6", "Shift+F6"]);
    expect(keys.get("Move through the sidebar")).toEqual(["↑", "↓"]);
    expect(keys.get("Rename a focused session")).toEqual(["F2"]);
    expect(keys.get("Open or close a focused project")).toEqual(["→", "←"]);
    expect(keys.get("Open a focused project’s menu")).toEqual(["Shift+F10", "ContextMenu"]);
    expect([...keys.keys()].filter(name => /session’s menu/u.test(name))).toEqual([]);
  }
});
