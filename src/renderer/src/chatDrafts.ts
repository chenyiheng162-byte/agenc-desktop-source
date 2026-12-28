/**
 * The text typed in each chat's composer. One composer serves every chat, so
 * the text is kept by chat, outside it: the app can empty one chat's box or
 * hand its text on while another chat, Settings or Market is on screen. In
 * memory only, for as long as the app runs.
 */
import { useSyncExternalStore, type SetStateAction } from "react";

const texts = new Map<string, string>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function setChatDraft(chat: string, update: SetStateAction<string>): void {
  const before = texts.get(chat) ?? "";
  const text = typeof update === "function" ? update(before) : update;
  if (text === before) return;
  if (text === "") texts.delete(chat);
  else texts.set(chat, text);
  for (const listener of listeners) listener();
}

const pendingMoves = new Set<(from: string, to: string) => void>();
export function onPendingChatCreated(move: (from: string, to: string) => void) {
  pendingMoves.add(move);
  return () => { pendingMoves.delete(move); };
}

/** A chat that goes on under a new id (Core made it, another agent took it over, or its agent ended) keeps what was typed. */
export function moveChatDraft(from: string, to: string, reason?: "created"): void {
  // Same chat, new ID. Do not send files along on a transfer to another agent.
  if (reason === "created") for (const move of pendingMoves) move(from, to);
  const text = texts.get(from) ?? "";
  if (text === "") return;
  setChatDraft(from, "");
  setChatDraft(to, text);
}

export function useChatDraft(chat: string | undefined): string {
  const read = (): string => chat === undefined ? "" : texts.get(chat) ?? "";
  return useSyncExternalStore(subscribe, read, read);
}
