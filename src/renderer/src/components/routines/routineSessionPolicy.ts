import type { PendingPermission, SessionInfo } from "../../../../shared/types.js";
import type { SessionMeta } from "../../sessionMeta.js";

/** A default for future chats is never authority to approve an existing run. */
export function mayAutoTrustSession(meta: SessionMeta | undefined, session: SessionInfo | undefined): boolean {
  if (meta?.routineId) return false;
  return (session?.permissionMode ?? meta?.permissionMode) === "bypassPermissions";
}

/** Core asks only because it does not trust the chat's folder. An agent's words on a card are never read as Core's. */
export function asksForFolderTrust(permission: Pick<PendingPermission, "kind" | "reason" | "onceOnly">): boolean {
  return permission.kind !== "cross_provider_spawn" && permission.onceOnly !== true && /untrusted policy/i.test(permission.reason ?? "");
}
