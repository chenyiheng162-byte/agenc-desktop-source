import { describe, expect, it } from "vitest";
import { AcpEngine } from "../outsideAgents/chat/acpEngine.js";
import { ClaudeEngine } from "../outsideAgents/chat/claudeEngine.js";
import { CodexEngine } from "../outsideAgents/chat/codexEngine.js";
import { FakeProcess } from "../outsideAgents/chat/fakeProcess.js";
import { botProblem, engineClient, type BotClient } from "./botClient.js";
import { HostRelay } from "./botSession.js";

const ask = (bot: BotClient) => bot.ask("chat", "Hello", new AbortController().signal);
function codex(account: string | null = "chatgpt", effort = "max") {
  const child = new FakeProcess((m, p) => {
    const result = m.method === "model/list" ? { data: [{ model: "gpt-6.2-sol", supportedReasoningEfforts: [{ reasoningEffort: "max" }] }] }
      : m.method === "account/read" ? { requiresOpenaiAuth: true, account: account ? { type: account } : null }
      : m.method === "thread/start" ? { thread: { id: "thread", modelProvider: "openai" } }
      : m.method === "turn/start" ? { turn: { id: "turn" } } : {};
    if (m.id != null) p.emit({ id: m.id, result });
    if (m.method === "turn/start") setImmediate(() => {
      const turn = { id: "turn", status: "completed" };
      const ids = { threadId: "thread", turnId: turn.id };
      p.emit({ method: "item/agentMessage/delta", params: { ...ids, itemId: "a", delta: "Hel" } });
      p.emit({ method: "item/completed", params: { ...ids, item: { id: "a", type: "agentMessage", text: "Hello!" } } });
      p.emit({ method: "turn/completed", params: { ...ids, turn } });
    });
  });
  const engine = new CodexEngine({ cwd: "/empty", clientVersion: "test", requireChatGPT: true,
    externallySandboxed: false, spawn: async () => child });
  return { child, bot: engineClient(engine, { agent: "codex", model: "gpt-6.2-sol", effort }) };
}

describe("VM chat clients", () => {
  it("checks the VM account and the effort, then emits a single final answer", async () => {
    const { child, bot } = codex();
    await expect(ask(bot)).resolves.toBe("Hello!");
    expect(child.written).toContainEqual(expect.objectContaining({ method: "account/read", params: { refreshToken: false } }));
    expect(child.written).toContainEqual(expect.objectContaining({ method: "turn/start", params: expect.objectContaining({
      model: "gpt-6.2-sol", effort: "max", sandboxPolicy: { type: "readOnly", networkAccess: false },
    }) }));
    bot.close();
  });
  it.each([null, "apiKey", "unknown"])("refuses a Codex account of type %s before a turn", async account => {
    const { child, bot } = codex(account);
    await expect(ask(bot)).rejects.toThrow(/ChatGPT/);
    expect(child.written).not.toContainEqual(expect.objectContaining({ method: "turn/start" }));
    bot.close();
  });
  it("speaks of this computer, which need not be a VM", async () => {
    expect(botProblem({ agent: "codex" }, { PATH: "/nowhere" })).toBe("Codex is missing from PATH on this computer.");
    await expect(ask(codex(null).bot)).rejects.toThrow("Sign in to Codex with ChatGPT on this computer.");
  });
  it("does not substitute another effort", async () => {
    const { child, bot } = codex("chatgpt", "high");
    await expect(ask(bot)).rejects.toThrow(/model and effort/);
    expect(child.written).not.toContainEqual(expect.objectContaining({ method: "turn/start" }));
    bot.close();
  });
  it("accepts only the paired Grok ACP text", async () => {
    const child = new FakeProcess((m, p) => {
      if (m.method === "initialize") p.emit({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      if (m.method === "session/new") p.emit({ jsonrpc: "2.0", id: m.id, result: { sessionId: "session" } });
      if (m.method === "session/prompt") {
        p.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "session",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Grok reply" } } } });
        p.emit({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
      }
    });
    const engine = new AcpEngine({ harness: "grok", label: "Grok Build", clientVersion: "test", cwd: "/empty",
      yoloMeta: true, spawn: async () => ({ process: child, mcpServers: [] }) });
    const bot = engineClient(engine, { agent: "grok" });
    await expect(ask(bot)).resolves.toBe("Grok reply");
    expect(child.written).toContainEqual(expect.objectContaining({ method: "session/new",
      params: expect.objectContaining({ mcpServers: [], _meta: { yoloMode: false } }) }));
    bot.close();
  });
  it("accepts Claude stream-json without returning usage or an extra result", async () => {
    const child = new FakeProcess((m, p) => {
      if (m.type === "user") {
        p.emit({ type: "assistant", message: { id: "m", role: "assistant", content: [{ type: "text", text: "Claude reply" }] } });
        p.emit({ type: "result", subtype: "success", result: "Claude reply", is_error: false });
      }
    });
    const bot = engineClient(new ClaudeEngine({ spawn: async () => child }), { agent: "claude-code" });
    await expect(ask(bot)).resolves.toBe("Claude reply");
    bot.close();
  });
  it("rejects an attempt to answer a cancelled relay turn", async () => {
    const frames: string[] = [];
    const relay = new HostRelay(line => frames.push(line));
    const controller = new AbortController();
    const first = relay.ask("chat", "first", controller.signal);
    controller.abort();
    await expect(first).rejects.toThrow();
    const next = ask(relay);
    const answer = (n: number) => JSON.stringify({ kind: "answer", id: JSON.parse(frames[n]).id, text: String(n) });
    relay.receive(answer(0));
    relay.receive(answer(2));
    await expect(next).resolves.toBe("2");
  });
});
