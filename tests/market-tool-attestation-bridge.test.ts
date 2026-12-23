import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// One approval for Market actions. The pinned Core asks the person to vouch
// that an MCP tool it does not know writes no files ("Write targets unknown").
// For Desktop's own Market tools on the server Desktop attached to the chat,
// Desktop answers that itself, so the Market card is the only approval. Every
// other request still reaches the person. The daemon is a fixture.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), attach: vi.fn(), resume: vi.fn(), connect: vi.fn(),
  listeners: [] as ((message: JsonObject) => void)[],
  releaseSend: undefined as (() => void) | undefined,
  connectOptions: [] as { onDisconnect?: (error?: Error) => void; capabilities?: JsonObject }[],
  pendingRequests: [] as JsonObject[],
  activeTurnId: undefined as string | undefined,
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";
import { coreNoFsWriteReason } from "../src/main/market/marketToolAttestation.js";

const session = "conv-market", turnId = "turn-market-1";
const cwd = "/fixture/project", time = "2026-11-25T15:00:00.000Z";
const row = { sessionId: session, agentId: session, cwd, status: "idle", createdAt: time };
const server = "agenc-desktop-control";
let bridge: DaemonBridge;
let events: IpcEvent[];
let attachServer: string | null;


function notify(params: JsonObject, method = "event.session_event"): void {
  for (const listener of mocks.listeners) listener({ jsonrpc: "2.0", method, params: { sessionId: session, ...params } });
}
function cards() {
  return events.filter((event): event is Extract<IpcEvent, { kind: "permission-request" }> => event.kind === "permission-request")
    .map(event => event.permission);
}
const rpcs = (method: string) => mocks.request.mock.calls.filter(([name]) => name === method).map(([, params]) => params as JsonObject);
function request(requestId: string, toolName: string, extra: JsonObject = {}): JsonObject {
  return { eventId: `${requestId}:request_permissions`, requestId, callId: `call_${requestId}`, turnId, clientMessageId: "cm-1",
    toolName, input: { action: "create", name: "Proofreading" }, ...extra };
}
function marketAsk(requestId: string, tool = "market_offer", serverName = server): JsonObject {
  return request(requestId, `mcp.${serverName}.${tool}`, {
    permissions: ["tool.use", "mcp_no_fs_writes"], reason: coreNoFsWriteReason(serverName, tool) });
}

async function startTurn(): Promise<void> {
  expect(bridge.prompt({ sessionId: session, content: "make a proofreading service", operationId: "op-1", clientMessageId: "cm-1" }).accepted).toBe(true);
  await vi.waitFor(() => expect(rpcs("message.send")).toHaveLength(1));
  notify({ event: { type: "user_message", messageId: "cm-1", payload: { message: "make a proofreading service", messageId: "cm-1" } } });
  notify({ turnId, clientMessageId: "cm-1", event: { type: "turn_started", payload: { turnId, clientMessageId: "cm-1" } } });
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; mocks.listeners = []; mocks.releaseSend = undefined;
  mocks.connectOptions = []; mocks.pendingRequests = []; mocks.activeTurnId = undefined;
  attachServer = server;
  mocks.request.mockImplementation(async (method: string, params: JsonObject) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "session.list") return { sessions: [row] };
    if (method === "tool.approve" || method === "tool.deny" || method === "session.cancelTurn") return {};
    if (method === "session.mcp.addServer") {
      const config = params.config as { name: string };
      return { success: true, sessionId: params.sessionId, serverName: config.name, toolCount: 12 };
    }
    if (method === "message.send") {
      await new Promise<void>(resolve => { mocks.releaseSend = resolve; });
      return { messageId: "cm-1", disposition: "accepted", terminal: { code: 0, message: "done" } };
    }
    // Core names the session's permission mode; the attestation is answered only in a known mode other than Plan.
    if (method === "permission.list") return { permissions: [{ permissionId: "mode:fixture", subject: "permission-mode", action: "default", scope: "session" }],
      pendingRequests: mocks.pendingRequests };
    if (method === "session.transcript.v2") return { schemaVersion: 2, sessionId: session, runId: session,
      historyEpoch: "fixture", asOfSequence: 0, messages: [], planModeSequence: 0 };
    if (method === "session.snapshot" || method === "session.applyConfig") return {};
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.attach.mockResolvedValue({ attach: { agentId: session, sessionIds: [session] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.connect.mockImplementation(async (options: (typeof mocks.connectOptions)[number]) => {
    mocks.connectOptions.push(options);
    return {
      request: mocks.request, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
      onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => {
        mocks.listeners.push(listener);
        return () => { mocks.listeners = mocks.listeners.filter(item => item !== listener); };
      },
      spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach, stopAgent: async () => {},
    };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  if (process.env.MARKET_ATTEST_NO_TOOLS !== "1") bridge.setDesktopToolConfig(() => {
    if (attachServer === null) throw new Error("no Desktop tools");
    return { name: attachServer, transport: "http", endpoint: "http://localhost/mcp", headers: { Authorization: "Bearer x" }, localOnly: true, required: true };
  });
  await bridge.start();
});
afterEach(async () => { mocks.releaseSend?.(); await bridge.stop(); });

describe("Market tools ask once, on the Market card", () => {
  it("answers Core's no-file-write question for a Market tool itself: no card, this call only", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    for (const [id, tool] of [["r1", "market_offer"], ["r2", "market_find"], ["r3", "market_hire"], ["r4", "market_post"],
      ["r5", "market_work"], ["r6", "market_review"], ["r7", "market_status"], ["r8", "market_open_tasks"]] as const) {
      notify(marketAsk(id, tool), "event.permission_request");
    }
    await vi.waitFor(() => expect(rpcs("tool.approve")).toHaveLength(8));
    expect(rpcs("tool.approve")[0]).toEqual({ sessionId: session, requestId: "r1", scope: "once" });
    expect(cards()).toEqual([]);
    expect(rpcs("tool.deny")).toEqual([]);
  });

  it("shows the person the agent's words to other people, and answers a reading call of the same tool itself", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ ...marketAsk("read", "market_job"), input: { jobId: "job-1", action: "history" } }, "event.permission_request");
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "read", scope: "once" }]));
    const input = { jobId: "job-1", action: "send", message: { kind: "reply", id: "00000000-0000-4000-8000-000000000001", parent: null, body: "The notes of the project." } };
    notify({ ...marketAsk("send", "market_job"), input }, "event.permission_request");
    notify({ ...marketAsk("ask", "market_inquiry"), input: { action: "ask", listing: "L", text: "When?" } }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()).toMatchObject([
      { requestId: "send", toolName: `mcp.${server}.market_job`, input, reason: "Sends this message to the other side of the job:\nThe notes of the project." },
      { requestId: "ask", reason: "Posts this where anyone can read it:\nWhen?" }]);
    expect(rpcs("tool.approve")).toHaveLength(1);
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "deny" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toHaveLength(1));
    expect(rpcs("tool.approve")[1]).toEqual({ sessionId: session, requestId: "send", scope: "once" });
  });

  it("asks about every message again, whatever answer the window sends for the first", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    // Core's rule for an MCP tool (session-grant-scope.ts): an answer for the session covers every later call of it.
    const covered = () => rpcs("tool.approve").some(approval => approval.scope !== "once");
    const send = (id: string, body: string) => {
      if (covered()) return;
      notify({ ...marketAsk(id, "market_job"), input: { jobId: "job-1", action: "send",
        message: { kind: "reply", id: "00000000-0000-4000-8000-000000000001", parent: null, body } } }, "event.permission_request");
    };
    send("first", "The draft is ready.");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toMatchObject({ onceOnly: true, reason: "Sends this message to the other side of the job:\nThe draft is ready." });
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "first", scope: "once" }]));
    // The line in the chat says what was answered.
    expect(events.filter(event => event.kind === "permission-resolved")).toMatchObject([{ decision: { behavior: "allow", scope: "once" } }]);
    send("second", "The notes of the project.");
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    expect(cards()[1]).toMatchObject({ requestId: "second", onceOnly: true, reason: "Sends this message to the other side of the job:\nThe notes of the project." });
    expect(bridge.respondPermission(cards()[1]!.pendingId, { behavior: "deny" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toHaveLength(1));
    expect(rpcs("tool.approve")).toHaveLength(1);
  });

  it("passes no yes on for words the card could not show", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ ...marketAsk("blind", "market_job"), input: { jobId: "job-1", action: "send" } }, "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    const reason = "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent.";
    expect(cards()[0]).toMatchObject({ cannotAllow: true, reason });
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.deny")).toEqual([{ sessionId: session, requestId: "blind", reason }]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("keeps the answer for the whole chat on every other tool", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify(marketAsk("other", "market_job", "someone-else"), "event.permission_request");
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).not.toHaveProperty("onceOnly");
    expect(bridge.respondPermission(cards()[0]!.pendingId, { behavior: "allow", scope: "session" })).toBe(true);
    await vi.waitFor(() => expect(rpcs("tool.approve")).toEqual([{ sessionId: session, requestId: "other", scope: "session" }]));
  });

  it("still asks the person for a shell command, a file edit and another server's tool in the same chat", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify(request("shell", "exec_command", { permissions: ["tool.use"], input: { cmd: "rm -rf build" }, reason: "Permission required to use exec_command" }), "event.permission_request");
    notify(request("edit", "Write", { permissions: ["tool.use"], input: { file_path: "README.md", content: "x" } }), "event.permission_request");
    notify(marketAsk("other", "market_offer", "someone-else"), "event.permission_request");
    notify(marketAsk("terminal", "terminal_run"), "event.permission_request");
    notify(request("escape", `mcp.${server}.market_offer`, { permissions: ["tool.use", "mcp_no_fs_writes", "run_without_sandbox"],
      reason: coreNoFsWriteReason(server, "market_offer") }), "event.permission_request");
    await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["shell", "edit", "other", "terminal", "escape"]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("asks the person in Plan mode", async () => {
    await startTurn();
    await vi.waitFor(() => expect(rpcs("session.mcp.addServer")).toHaveLength(1));
    notify({ turnId, clientMessageId: "cm-1", event: { type: "run_runtime_settings_changed", payload: { permissionMode: "plan" } } });
    notify(marketAsk("plan"), "event.permission_request");
    await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["plan"]));
    expect(rpcs("tool.approve")).toEqual([]);
  });

  it("asks the person when this app attached no Desktop tools to the chat", async () => {
    await bridge.stop();
    vi.stubEnv("MARKET_ATTEST_NO_TOOLS", "1");
    try {
      events = []; mocks.request.mockClear();
      bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
      await bridge.start();
      await startTurn();
      notify(marketAsk("r1"), "event.permission_request");
      await vi.waitFor(() => expect(cards().map(card => card.requestId)).toEqual(["r1"]));
      expect(rpcs("session.mcp.addServer")).toEqual([]);
      expect(rpcs("tool.approve")).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });
});
