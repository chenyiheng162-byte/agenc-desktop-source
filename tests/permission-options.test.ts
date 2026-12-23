import { describe, expect, it } from "vitest";

import {
  PERMISSION_OPTIONS,
  permissionOptionsFor,
} from "../src/renderer/src/components/SettingsView.js";

describe("permissionOptionsFor", () => {
  it("offers only sandboxed modes on Windows", () => {
    expect(permissionOptionsFor("win32").map((option) => option.value)).toEqual([
      "default", "plan", "acceptEdits",
    ]);
  });

  it("offers every mode on macOS and Linux", () => {
    expect(permissionOptionsFor("darwin")).toEqual(PERMISSION_OPTIONS);
    expect(permissionOptionsFor("linux")).toEqual(PERMISSION_OPTIONS);
  });
});
