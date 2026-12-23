import { describe, expect, it } from "vitest";
import { assertCorePermission } from "../src/shared/sessionPermission.js";
import { effectivePermissionMode } from "../src/renderer/src/settings.js";

describe("effectivePermissionMode", () => {
  it("keeps a valid stored mode and falls back to default elsewhere", () => {
    expect(effectivePermissionMode("plan", "darwin")).toBe("plan");
    expect(effectivePermissionMode("acceptEdits", "linux")).toBe("acceptEdits");
    expect(effectivePermissionMode(null, "darwin")).toBe("default");
    expect(effectivePermissionMode("nonsense", "linux")).toBe("default");
  });

  it("migrates the previous forced Bypass setting and keeps sandboxed choices", () => {
    for (const mode of [null, "bypassPermissions", "invalid"]) {
      expect(effectivePermissionMode(mode, "win32")).toBe("default");
    }
    for (const mode of ["default", "plan", "acceptEdits"]) {
      expect(effectivePermissionMode(mode, "win32")).toBe(mode);
      expect(() => assertCorePermission(mode, "win32")).not.toThrow();
    }
    expect(effectivePermissionMode("bypassPermissions", "darwin")).toBe("bypassPermissions");
  });
  it("rejects obsolete Windows requests at the main process", () => {
    for (const mode of ["bypassPermissions", "unknown", null]) {
      expect(() => assertCorePermission(mode, "win32")).toThrow(/require isolation/);
    }
    expect(() => assertCorePermission(undefined, "win32")).not.toThrow();
    expect(() => assertCorePermission("bypassPermissions", "linux")).not.toThrow();
  });
});
