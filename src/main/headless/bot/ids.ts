/** Short names a chat can repeat. Always the same for the same thing. */
import { createHash } from "node:crypto";

export type ShortKind = "job" | "order" | "service";

/** "job-3f9a1c2b": a job by its task, an order by the wallet's job id, a service by its offer id. */
export function shortId(kind: ShortKind, subject: string): string {
  return `${kind}-${createHash("sha256").update(`${kind}:${subject}`).digest("hex").slice(0, 8)}`;
}
