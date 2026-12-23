import { z } from "zod";
import type { PendingPermission, TranscriptSnapshot, UiTurnEvent } from "./types.js";

// This is the entire browser interface. A name selects a schema here and one
// explicit branch in the host. It is never forwarded as a Core method name.
const empty = z.strictObject({});
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const selection = { provider: id, model: z.string().max(200).min(1) };
export const calls = {
  // Consumes the terminal code once. The browser stores a second, origin-bound part.
  pair: z.strictObject({ code: token }),
  // Starts one authenticated stream. Replacing a viewer retires its turn and approvals.
  connect: z.strictObject({ takeover: z.boolean() }),
  // Names and saved chats for this project only. No configuration or credentials.
  state: empty,
  // Can only start the installed program after the previous process has exited.
  restart: empty,
  // Both selections must exist in the host's provider catalog. The host fixes the folder and policy.
  create: z.strictObject(selection),
  // Only ids the host created in this project can be read or changed.
  open: z.strictObject({ id }),
  // Stages a catalog choice on an idle chat. Never accepts endpoints or credentials.
  model: z.strictObject({ id, ...selection }),
  // One bounded text turn. No metadata, environment, commands or file access through this call.
  send: z.strictObject({ id, text: z.string().max(65_536).refine(value => !!value.trim()) }),
  // Can only interrupt this page's current turn.
  stop: z.strictObject({ id }),
  // A random single-use handle, not Core's id. No grants beyond the current tool.
  decide: z.strictObject({
    pendingId: token, allow: z.boolean(),
    answers: z.record(z.string().max(1024), z.string().max(8192)).optional(),
  }),
  // A search term, never a path to open. Only relative names from the project index.
  files: z.strictObject({ query: z.string().max(256).refine(q => !q.includes("..") && !/^[\\/]|[\0-\x1f]/.test(q)) }),
  // A single public feed. Neither the destination nor any headers come from the page.
  jobs: empty,
};
export type Name = keyof typeof calls;
export type Input<K extends Name> = z.infer<(typeof calls)[K]>;
export type Call = { [K in Name]: { name: K; input: Input<K> } }[Name];
export function parseCall(name: string, value: unknown): Call | null {
  if (!Object.hasOwn(calls, name)) return null;
  const parsed = calls[name as Name].safeParse(value);
  return parsed.success ? { name, input: parsed.data } as Call : null;
}

export type Model = Input<"create">;
export type Chat = Model & { id: string; title: string };
export type Job = { title: string; reward: string; end: string; url: string };
export const NO_MODEL = "Set XAI_API_KEY, OPENAI_API_KEY or ANTHROPIC_API_KEY in the terminal and start AgenC again.";
export interface WebState {
  folderProblem?: string;
  commandNotice?: string;
  core: "starting" | "ready" | "finishing" | "stopped";
  folder: string;
  timeline: boolean;
  chats: Chat[];
  models: Model[];
}
export interface Results {
  pair: { proof: string };
  state: WebState;
  restart: null;
  create: Chat;
  open: TranscriptSnapshot;
  model: Chat;
  send: null;
  stop: null;
  decide: null;
  files: string[];
  jobs: Job[];
}
export type BrowserBridge = { [K in keyof Results]: (input: Input<K>) => Promise<Results[K]> };
export type PageEvent =
  | { kind: "connected"; lease: string }
  | { kind: "replaced" }
  | { kind: "core"; status: WebState["core"] }
  | { kind: "submitted"; id: string; operationId: string; text: string }
  | { kind: "event"; event: UiTurnEvent }
  | { kind: "permission"; permission: PendingPermission }
  | { kind: "finished"; code: number; reason?: string }
  | { kind: "resolved"; pendingId: string };
