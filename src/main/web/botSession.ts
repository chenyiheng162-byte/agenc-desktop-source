import { randomUUID } from "node:crypto";
import type { TranscriptEntry, TranscriptSnapshot } from "../../shared/types.js";
import type { Call, Chat, PageEvent, WebState } from "../../shared/web.js";
import { BotError, type BotClient, type BotOptions } from "./botClient.js";

// A VM that already has a bot can relay plain text. The browser never picks a
// command, endpoint or program. Only the parent that owns stdin can answer.
export class HostRelay implements BotClient {
  #pending?: { id: string; finish: (text?: string) => void };
  constructor(private readonly write: (line: string) => void) {}
  ask(chat: string, text: string, signal: AbortSignal) {
    return new Promise<string>((resolve, reject) => {
      if (this.#pending || signal.aborted) return reject(new BotError("Bot busy or stopped."));
      const id = randomUUID();
      const finish = (reply?: string) => {
        signal.removeEventListener("abort", cancel);
        this.#pending = undefined;
        if (reply === undefined) reject(new BotError("Bot stopped."));
        else resolve(reply);
      };
      const cancel = () => {
        finish();
        this.write(JSON.stringify({ kind: "cancel", id }));
      };
      this.#pending = { id, finish };
      signal.addEventListener("abort", cancel, { once: true });
      this.write(JSON.stringify({ kind: "question", id, chat, text }));
    });
  }
  receive(line: string) {
    if (!this.#pending || line.length > 524288) return;
    let value;
    try { value = JSON.parse(line); } catch { return; }
    if (value?.id !== this.#pending.id) return;
    if (value.kind === "error") this.#pending.finish();
    if (value.kind === "answer" && typeof value.text === "string" && value.text.trim() && value.text.length <= 262144) {
      this.#pending.finish(value.text);
    }
  }
  close() { this.#pending?.finish(); }
}

export interface BotRoute {
  selection: BotOptions;
  open: () => BotClient;
}

type WebCall = Exclude<Call, { name: "connect" | "pair" | "files" | "jobs" }>;
type Conversation = { chat: Chat; entries: TranscriptEntry[]; client?: BotClient; ended?: boolean };

// No Core credentials, persisted transcripts or wallet tools on this route.
// A process belongs to exactly one chat and one active page lease.
export class BotSession {
  readonly #chats = new Map<string, Conversation>();
  #turn?: { id: string; controller: AbortController };
  #active?: Conversation;
  #closed = false;
  constructor(private readonly route: BotRoute, private readonly folder: string,
    private readonly emit: (event: PageEvent) => void, private readonly containsSecret: (value: unknown) => boolean) {}

  start() { this.emit({ kind: "core", status: "ready" }); }
  disconnect() {
    const pending = this.#turn;
    this.#turn = undefined;
    pending?.controller.abort();
    this.#retire();
  }
  #retire() {
    if (this.#active?.client) {
      this.#active.client.close();
      this.#active.client = undefined;
      this.#active.ended = true;
    }
    this.#active = undefined;
  }
  async close() {
    this.#closed = true;
    this.disconnect();
    this.#chats.clear();
  }
  async call(call: WebCall) {
    const { agent, model, effort } = this.route.selection;
    const choice = { provider: agent, model: model ?? (agent === "host" ? "Connected bot" : "CLI default") };
    if (this.#closed) throw new Error("Stopped");
    if (call.name === "state") {
      return { timeline: true, core: "ready", folder: this.folder, models: [choice],
        chats: [...this.#chats.values()].reverse().map(c => c.chat),
        commandNotice: (agent === "host" ? "Your connected bot receives your messages." :
          "Using " + agent + (effort ? " (" + effort + ")" : "") + " in a separate empty folder.") +
          " Text only. Chats stay in memory until this server stops. Start a new chat after stopping a reply, reconnecting or switching chats."
      } satisfies WebState;
    }
    if (call.name === "stop") {
      if (this.#turn?.id !== call.input.id) throw new Error("No matching turn");
      this.#turn.controller.abort();
      return null;
    }
    if (this.#turn || call.name === "decide" || call.name === "restart") throw new Error("Unavailable");
    if (call.name === "create" || call.name === "model") {
      if (call.input.provider !== choice.provider || call.input.model !== choice.model) throw new Error("Unknown model");
      if (call.name === "create") {
        if (this.#chats.size >= 32) throw new Error("Too many chats");
        const chat = { ...choice, id: randomUUID(), title: "New chat" };
        this.#chats.set(chat.id, { chat, entries: [] });
        return chat;
      }
    }
    const id = call.input.id;
    const item = this.#chats.get(id);
    if (!item) throw new Error("Unknown chat");
    if (call.name === "model") return item.chat;
    if (call.name === "open") {
      return { schemaVersion: 1, sessionId: id, entries: [...item.entries],
        ...(item.ended ? { notContinuable: true as const } : {}) } satisfies TranscriptSnapshot;
    }
    if (this.containsSecret(call.input.text)) throw new Error("Start a new chat");
    if (item.ended || item.entries.length >= 100) {
      // The page reads a refused request as a delivery it could not confirm.
      this.emit({ kind: "finished", code: 1, reason: "This chat has ended. Start a new chat." });
      return null;
    }
    if (this.#active !== item) this.#retire();
    const text = call.input.text;
    const client = item.client ??= this.route.open();
    this.#active = item;
    if (!item.entries.length) item.chat.title = text.trim().split("\n")[0].slice(0, 80);
    const operationId = randomUUID();
    item.entries.push({ role: "user", text, id: operationId });
    this.emit({ kind: "submitted", id, operationId, text });
    const controller = new AbortController();
    this.#turn = { id, controller };
    let reason: string | undefined;
    const timer = setTimeout(() => {
      reason = "The bot did not answer within three minutes. Start a new chat.";
      controller.abort();
    }, 180_000);
    void client.ask(id, text, controller.signal).then(reply => {
      if (controller.signal.aborted || this.containsSecret(reply)) throw new Error("Stopped");
      item.entries.push({ role: "assistant", text: reply, id: randomUUID() });
      this.emit({ kind: "event", event: { type: "text_delta", turnId: operationId, delta: reply } });
      this.emit({ kind: "event", event: { type: "message_committed", turnId: operationId, text: reply } });
      return 0;
    }).catch(error => {
      if (!controller.signal.aborted) reason = error instanceof BotError ? error.message : "The bot did not answer. Start a new chat.";
      else reason ??= "Stopped. Start a new chat to continue.";
      if (this.#turn?.controller === controller) this.#retire();
      return controller.signal.aborted ? 130 : 1;
    }).then(code => {
      clearTimeout(timer);
      if (this.#turn?.controller !== controller) return;
      this.#turn = undefined;
      this.emit({ kind: "finished", code, ...(reason ? { reason } : {}) });
    });
    return null;
  }
}
