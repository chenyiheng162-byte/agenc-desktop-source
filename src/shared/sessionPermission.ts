import type { PermissionMode, SessionInfo } from "./types.js";

/** The daemon executes interactive default mode as unattended. */
export function permissionModeFromCore(value: unknown): PermissionMode | undefined {
  if (value === "unattended") return "default";
  return value === "default" || value === "plan" || value === "acceptEdits" || value === "bypassPermissions"
    ? value : undefined;
}

/** Defaults belong to new conversations; an existing session needs Core's mode. */
export function activeSessionPermission(
  session: Pick<SessionInfo, "permissionMode"> | null,
  defaultMode: PermissionMode,
): PermissionMode | undefined {
  return session === null ? defaultMode : session.permissionMode;
}

/** Enforce the Core policy in the main process too, including stale callers. */
export function assertCorePermission(mode: unknown, platform: string): void {
  if (platform === "win32" && mode !== undefined && mode !== "default" &&
      mode !== "plan" && mode !== "acceptEdits") {
    throw new Error("Choose Ask, Plan or Edits. Windows commands require isolation.");
  }
}
