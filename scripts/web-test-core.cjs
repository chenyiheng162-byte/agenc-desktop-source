// A fixture for the pipe protocol. Its only provider is the test's own loopback server.
const { createInterface } = require("node:readline");
const { existsSync, writeFileSync, mkdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const lines = createInterface({ input: process.stdin });
const home = process.env.AGENC_HOME;
const xdg = process.env.XDG_STATE_HOME;
assert.equal(home, join(xdg || process.env.HOME, xdg ? "agenc-desktop-web" : ".agenc-desktop-web", "core"));
const provider = async text => {
  const url = new URL(process.env.OPENAI_BASE_URL);
  assert.equal(url.hostname, "127.0.0.1");
  return (await fetch(url, { method: "POST", body: text })).text();
};
if (!args.length || args[0] === "-p") {
  assert.equal(process.env.AGENC_PROVIDER, "openai");
  assert.equal(process.env.AGENC_DESKTOP_PIPES, "1");
  assert.ok(process.connected);
  assert.equal(process.env.AGENC_ONBOARDING, "0");
  if (!args.length) {
    console.log("Terminal ready");
    lines.on("line", async text => console.log(await provider(text)));
  } else {
    assert.equal(args.length, 2);
    lines.close();
    process.stdin.pause();
    provider(args[1]).then(answer => console.log(answer));
  }
} else {
  assert.deepEqual(args, ["daemon", "start", "--foreground", "--stdio"]);
  writeFileSync(join(home, "test.pid"), String(process.pid));
  const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  const reply = (id, result) => send({ id, result });
  const sessions = new Map();
  // Core may already have restored the agent at startup on the next launch.
  const recovery = join(home, "restored.json");
  if (existsSync(recovery)) {
    const row = JSON.parse(readFileSync(recovery, "utf8"));
    sessions.set("session_" + crypto.randomUUID(), row);
  }
  const guarded = ["exec_command", "FileRead", "Edit", "MultiEdit", "Write", "Glob", "Grep", "AskUserQuestion"];
  const rules = new Set();
  let active;
  const event = (method, params) => send({ method, params: { sessionId: active.sessionId, turnId: active.turnId,
    clientMessageId: active.clientMessageId, ...params } });
  function finish(text, code = 0) {
    const { turnId, sessionId, id } = active;
    const chat = sessions.get(sessionId);
    if (text) {
      event("event.message_chunk", { delta: text });
      chat.messages.push({ role: "assistant", text });
    }
    writeFileSync(chat.path, JSON.stringify(chat.messages));
    reply(id, { turnId, terminal: { code } });
    active = undefined;
  }
  lines.on("line", async line => {
    const { id, method, params: p } = JSON.parse(line);
    switch (method) {
      case "initialize":
        return reply(id, { protocolVersion: "1.39.0", protocol: { version: "1.39.0" },
          capabilities: { "daemon.methods": { "message.stream": true, "session.setModel": true, "session.permissions.mutateRule": true } } });
      case "agent.create": {
        assert.equal(p.cwd, process.cwd());
        assert.equal(p.envOverrides?.OPENAI_BASE_URL, process.env.OPENAI_BASE_URL);
        assert.ok(p.envOverrides?.OPENAI_API_KEY === process.env.OPENAI_API_KEY);
        assert.equal(p.envOverrides?.HOME, undefined);
        assert.deepEqual(p.toolPolicy, { enabledTools: guarded, frozenPermissionMode: true });
        assert.equal(p.runtimeOptions.dangerouslyBypassApprovalsAndSandbox, false);
        assert.equal(p.runtimeOptions.allowUntrustedHooks, false);
        if (!p.resumeSessionId) {
          assert.equal(p.permissionMode, "default");
          assert.equal(p.deferInitialTurn, true);
          assert.deepEqual(p.unattendedAllow, []);
        }
        const agentId = p.resumeSessionId ?? "conv-" + crypto.randomUUID();
        if ([...sessions.values()].some(row => row.agentId === agentId)) {
          return send({ id, error: { code: -32602, message: "Already running" } });
        }
        const dir = join(home, "projects", "test", "sessions", agentId);
        mkdirSync(dir, { recursive: true });
        const path = join(dir, "rollout-a.jsonl");
        const messages = p.resumeSessionId ? JSON.parse(readFileSync(path)) : [];
        if (p.resumeSessionId) assert.equal(p.resumeRolloutPath, path);
        writeFileSync(path, JSON.stringify(messages));
        const sessionId = "session_" + crypto.randomUUID();
        if (p.resumeSessionId) writeFileSync(recovery, JSON.stringify({ agentId, messages, path }));
        sessions.set(sessionId, { agentId, messages, path });
        return reply(id, { sessionId, agentId });
      }
      case "agent.attach": {
        const sessionIds = [...sessions.keys()].filter(key => sessions.get(key).agentId === p.agentId);
        return reply(id, { sessionIds, agentId: p.agentId });
      }
      case "session.permissions.mutateRule":
        assert.equal(p.operation, "add");
        assert.equal(p.behavior, "ask");
        assert.ok(guarded.includes(p.rule));
        rules.add(p.rule);
        return reply(id, { ...p, applied: true, sessionRules: { allow: [], deny: [], ask: [...rules] } });
      case "session.setModel": return reply(id, { applied: true, sessionId: p.sessionId });
      case "session.transcript": return reply(id, { sessionId: p.sessionId, messages: sessions.get(p.sessionId).messages });
      case "message.stream": {
        assert.equal(active, undefined);
        assert.equal(rules.size, guarded.length);
        const text = p.content;
        sessions.get(p.sessionId).messages.push({ role: "user", text });
        if (text === "exit") process.exit(2);
        active = { ...p, id, turnId: crypto.randomUUID() };
        if (text === "stall") return;
        event("event.session_event", { event: { type: "turn_started" } });
        const response = await provider(text);
        if (active?.id !== id) return;
        event("event.message_chunk", { delta: "Working " });
        if (text === "wait" || text === "slow cancel") return;
        if (text === "echo") {
          const key = process.env.OPENAI_API_KEY;
          event("event.message_chunk", { delta: key.slice(0, 7) });
          return finish(key.slice(7));
        }
        if (text === "large") {
          const key = process.env.OPENAI_API_KEY;
          // Over the page's 4 MB budget also as Node counts a waiting string, in UTF-16 units.
          event("event.message_chunk", { delta: "💬".repeat(2_200_000) + key.slice(0, 7) });
          return finish(key.slice(7) + "end");
        }
        if (text === "identified") {
          event("event.message_chunk", { delta: "Wait", eventId: "chunk-1", messageId: "m", sequence: 1 });
          return finish("");
        }
        if (text === "blocks") {
          const key = process.env.OPENAI_API_KEY;
          const session = (type, payload) => event("event.session_event", { event: { type, payload } });
          event("event.message_chunk", { delta: key.slice(0, 7) });
          session("token_count", { promptTokens: 2, completionTokens: 1, totalTokens: 3 });
          event("event.message_chunk", { delta: key.slice(7) + " Wait" });
          session("assistant_thinking_delta", { index: 0, delta: "Inspect" });
          session("plan_delta", { planItemId: "one", delta: "Edit" });
          session("tool_call_started", { callId: "one", toolName: "Write" });
          event("event.message_chunk", { delta: "First" });
          session("agent_message", { message: "First" });
          event("event.message_chunk", { delta: "Next" });
        }
        if (text === "tool" || text === "private" || text === "blocks") {
          event("event.permission_request", { requestId: "same-core-id", toolName: "Write", permissions: ["write"],
            input: { file_path: "notes.txt", content: text === "private" ? process.env.OPENAI_API_KEY : "Hello",
              __agencSessionAllowedRootsSig: "private-handle" }, fileWritePreview: { kind: "missing" } });
          return;
        }
        return finish(response);
      }
      case "tool.approve":
      case "tool.deny":
        assert.equal(p.requestId, "same-core-id");
        if (method === "tool.approve") assert.equal(p.scope, "once");
        reply(id, { requestId: p.requestId });
        if (active) finish(active.content === "blocks" ? "Last" : method === "tool.approve" ? "Allowed" : "Denied");
        return;
      case "session.cancelTurn":
        reply(id, {});
        if (active?.content === "slow cancel") {
          while (!existsSync(join(home, "finish-cancel"))) await new Promise(resolve => setTimeout(resolve, 10));
        }
        if (active) {
          assert.equal(p.expectedTurnId, active.turnId);
          finish("", 130);
        }
        return;
      default: throw new Error("Unexpected request " + method);
    }
  });
  lines.on("close", () => { writeFileSync(join(home, "test.closed"), "yes"); process.exit(0); });
}
