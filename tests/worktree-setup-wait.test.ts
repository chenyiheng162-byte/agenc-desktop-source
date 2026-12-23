import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { GitWorkflowSessionAdapter } from "../src/main/gitWorkflow.js";
import type { OutsideSessionRoute } from "../src/main/ipc.js";
import type { CancelTurnRequest, PromptRequest } from "../src/shared/types.js";

// The first message of a chat in a new worktree reaches no agent before the worktree is set up.
const mocks = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(), data: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => mocks.data, getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {}, webFrame: {}, webUtils: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { invoke: vi.fn() }, contextBridge: { exposeInMainWorld: () => {} },
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => process.env }));
vi.mock("../src/main/keystore.js", () => ({ getProviderKey: vi.fn(), decryptProviderKeys: vi.fn(), listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn() }));
// The trusted window's other services are not on this path.
vi.mock("../src/main/connectionsIpc.js", () => ({ registerConnectionsIpc: () => {} }));
vi.mock("../src/main/whisperIpc.js", () => ({ registerWhisperIpc: () => {} }));
import { registerIpc } from "../src/main/ipc.js";
import { createChildRunner } from "../src/main/delegation/delegationBoot.js";

const VARIABLES = ["HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_NOSYSTEM", "AGENC_DESKTOP_TIMELINE"];
let root: string;
let dir: string;
let saved: Record<string, string | undefined>;
let workflow: GitWorkflowSessionAdapter;
let bridge: DaemonBridge;
let outside: OutsideSessionRoute;
let sessions: { sessionId: string; cwd: string }[];
/** What reached an agent: messages and stops. */
let sent: string[];
let stopped: string[];
let answer: (runs: boolean) => void;

const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const frame = {};
const event = { sender: { isDestroyed: () => false, mainFrame: frame }, senderFrame: frame };
const invoke = (channel: string, ...args: unknown[]) => Promise.resolve(mocks.handlers.get(channel)!(event, ...args));
const message = (sessionId: string, n: number): PromptRequest => ({ sessionId, content: "hello", operationId: `op-${n}`, clientMessageId: `cm-${n}` });
const take = (request: PromptRequest) => {
  sent.push(request.sessionId);
  return { accepted: true as const, operationId: request.operationId, clientMessageId: request.clientMessageId, acceptedAt: "" };
};
const stop = async (request: CancelTurnRequest) => { stopped.push(request.sessionId); return { accepted: true as const, ...request }; };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A chat in a new worktree whose setup waits for the person. */
async function chat(sessionId: string): Promise<string> {
  const { cwd } = (await workflow.prepareSession(dir, { hint: "chat" }))!;
  sessions.push({ sessionId, cwd });
  return cwd;
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-setup-wait-")));
  saved = Object.fromEntries(VARIABLES.map(name => [name, process.env[name]]));
  mocks.data = join(root, "data");
  dir = join(root, "project");
  for (const folder of [mocks.data, dir, join(root, "home")]) mkdirSync(folder);
  Object.assign(process.env, { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1", AGENC_DESKTOP_TIMELINE: "1" });
  writeFileSync(join(root, "home", ".gitconfig"), "[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[commit]\n\tgpgSign = false\n");
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "setup.sh"), "sleep 0.2\necho done > made\n");
  git("add", ".");
  git("commit", "-q", "-m", "setup");
  sessions = [];
  sent = [];
  stopped = [];
  bridge = new Proxy({
    get snapshot() { return { status: "connected", sessions, agents: [], activeTurns: [] }; },
    configureGitWorkflow: (adapter: GitWorkflowSessionAdapter) => { workflow = adapter; },
    prompt: take, cancelTurn: stop,
  } as Record<string, unknown>, { get: (object, key) => key in object ? object[key as string] : typeof key === "string" ? () => Promise.resolve(undefined) : undefined }) as unknown as DaemonBridge;
  outside = { owns: id => id === "own", ownsPending: () => false, sessions: () => [], prompt: async (request: PromptRequest) => take(request), cancel: stop, onSessionsChanged: () => {},
    cwdOf: id => sessions.find(session => session.sessionId === id)?.cwd ?? null, busy: () => false } as unknown as OutsideSessionRoute;
  mocks.handlers.clear();
  registerIpc(bridge, {} as BrowserPane, undefined, () => true, outside, undefined, () => new Promise(resolve => { answer = resolve; }));
  await invoke("agenc:gitPanelSetSetup", dir, "setup.sh");
});
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("a chat's first message in a new worktree", () => {
  for (const id of ["core", "own"]) {
    it(`goes to ${id === "own" ? "the person's own agent" : "AgenC"} once the setup has ended`, async () => {
      const cwd = await chat(id);
      sessions.push({ sessionId: "elsewhere", cwd: dir }, { sessionId: "later", cwd });
      const admission = invoke("agenc:prompt", message(id, 1));
      // Another chat does not wait for this one's worktree.
      expect(await invoke("agenc:prompt", message("elsewhere", 2))).toMatchObject({ accepted: true });
      await pause(100);
      expect(sent).toEqual(["elsewhere"]);
      answer(true);
      expect(await admission).toMatchObject({ accepted: true, operationId: "op-1" });
      expect(existsSync(join(cwd, "made"))).toBe(true);
      expect(await invoke("agenc:prompt", message("later", 3))).toMatchObject({ accepted: true });
      expect(sent).toEqual(["elsewhere", id, "later"]);
    });

    it(`is not sent to ${id === "own" ? "the person's own agent" : "AgenC"} when the person stops it before`, async () => {
      const cwd = await chat(id);
      const admission = invoke("agenc:prompt", message(id, 1));
      await pause(20);
      expect(await invoke("agenc:cancelTurn", { sessionId: id, operationId: "op-1" })).toEqual({ accepted: true, sessionId: id, operationId: "op-1" });
      expect(await admission).toEqual({ accepted: false, operationId: "op-1", clientMessageId: "cm-1", code: "INVALID_REQUEST",
        message: "Not sent. You stopped it while the worktree was being set up." });
      expect([sent, stopped]).toEqual([[], []]);
      // Sent again it waits again, here for a no.
      const again = invoke("agenc:prompt", message(id, 2));
      await pause(20);
      answer(false);
      expect(await again).toMatchObject({ accepted: true });
      expect(existsSync(join(cwd, "made"))).toBe(false);
      await invoke("agenc:cancelTurn", { sessionId: id, operationId: "op-2" });
      expect([sent, stopped]).toEqual([[id], [id]]);
    });
  }
});

describe("a job handed to AgenC in a project whose chats get worktrees", () => {
  it("starts once the worktree is set up", async () => {
    const cwd = await chat("job");
    const turn = createChildRunner({ bridge, outside: null }).prompt("job", "work");
    await pause(50);
    expect(sent).toEqual([]);
    answer(true);
    await turn;
    expect([sent, existsSync(join(cwd, "made"))]).toEqual([["job"], true]);
  });
});
