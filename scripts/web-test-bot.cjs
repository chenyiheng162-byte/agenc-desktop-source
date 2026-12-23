#!/usr/bin/env node
// Stand-in native clients. Tests run this executable only, in an isolated home.
// Missing CLI credentials are intentional. A provider key here would be a leak.
if (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.XAI_API_KEY ||
    process.env.OPENAI_BASE_URL || !process.cwd().includes(".agenc-bot-")) process.exit(9);
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const args = process.argv.slice(2);
const codex = args.includes("app-server");
const grok = args.includes("--no-leader");
const answer = "Respuesta de prueba";
if (!codex && !grok && (!args.includes("stream-json") || !args.includes("--tools"))) process.exit(10);
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, type } = JSON.parse(line);
  const ok = result => send({ jsonrpc: "2.0", id, result });
  if (codex) {
    if (method === "model/list") return ok({ data: [{ model: "gpt-6.2-sol", supportedReasoningEfforts: [{ reasoningEffort: "max" }] }] });
    if (method === "thread/start") return ok({ thread: { id: "one", modelProvider: "openai" } });
    if (method === "account/read") return ok({ account: { type: "chatgpt" } });
    if (method === "turn/start") {
      if (params.model !== "gpt-6.2-sol" || params.effort !== "max" || params.sandboxPolicy.type !== "readOnly") process.exit(11);
      ok({ turn: { id: "t" } });
      send({ method: "turn/started", params: { threadId: "one", turn: { id: "t" } } });
      send({ method: "item/completed", params: { threadId: "one", turnId: "t", item: { id: "a", type: "agentMessage", text: answer } } });
      send({ method: "turn/completed", params: { threadId: "one", turn: { id: "t", status: "completed" } } });
    } else if (id !== undefined) ok({});
  } else if (grok) {
    if (method === "initialize") return ok({ protocolVersion: 1, agentCapabilities: {} });
    if (method === "session/new") return ok({ sessionId: "s" });
    if (method === "session/prompt") {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
      ok({ stopReason: "end_turn" });
    }
  } else if (type === "user") {
    send({ type: "assistant", message: { id: "m", role: "assistant", content: [{ type: "text", text: answer }] } });
    send({ type: "result", subtype: "success", result: answer, is_error: false });
  }
});
