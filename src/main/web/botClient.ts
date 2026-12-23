import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { findOnPath } from "../../shared/commandLaunch.js";
import { AcpEngine } from "../outsideAgents/chat/acpEngine.js";
import { ClaudeEngine } from "../outsideAgents/chat/claudeEngine.js";
import { CodexEngine } from "../outsideAgents/chat/codexEngine.js";
import { OutsideAuthRequired, safeCliName, type AgentProcess, type OutsideAgentEngine } from "../outsideAgents/chat/engine.js";
import { assertProjectAllowed, bubblewrapCommand, confinementAvailable, desktopFolders, movedPlaces, outsideAgentEnv, seatbeltCommand,
  type ConfinementPlan } from "../outsideAgents/confinement.js";
import { chatArgs, HARNESSES } from "../outsideAgents/harnesses.js";
import { spawnPiped } from "../outsideAgents/pipedProcess.js";
import type { BotName, Options } from "./machine.js";

export type LocalBot = Exclude<BotName, "host">;
export interface BotOptions {
  agent: BotName;
  model?: string;
  effort?: string;
}
export interface BotClient {
  ask(chat: string, text: string, signal: AbortSignal): Promise<string>;
  close(): void;
}

export class BotError extends Error {}
export const unavailable = "The agent did not answer. Check its sign-in and this computer's isolation settings.";
const isolation = "This computer cannot isolate the local CLI. Use --agent host with a connected bot.";
export function cliPath(agent: LocalBot, env: NodeJS.ProcessEnv) {
  return findOnPath(HARNESSES[agent].binary, env);
}

export function botProblem(opts: Pick<Options, "agent" | "model">, env: NodeJS.ProcessEnv) {
  if (!opts.agent || opts.agent === "host") return;
  if (opts.model && !safeCliName(opts.model)) return "Choose a valid model ID.";
  if (!cliPath(opts.agent, env)) return HARNESSES[opts.agent].label + " is missing from PATH on this computer.";
  if (!confinementAvailable().ok || process.platform === "win32") return isolation;
}

// Text-only chats use an empty project, never the caller's working tree, CLI hooks from that tree,
// a Market bridge or a Desktop control socket. A missing wall is an error, never an unconfined retry.
export function localClient(opts: BotOptions & { agent: LocalBot }, env: NodeJS.ProcessEnv, state: string, clientVersion: string): BotClient {
  const problem = botProblem(opts, env);
  if (problem) throw new BotError(problem);
  const agent = opts.agent;
  const file = cliPath(agent, env);
  if (!file || !isAbsolute(file) || !env.HOME || !isAbsolute(env.HOME)) throw new BotError(unavailable);
  const home = realpathSync(env.HOME);
  const cwd = mkdtempSync(join(home, ".agenc-bot-"));
  const plan: ConfinementPlan = {
    harness: agent, home, cwd, uid: process.getuid!(), configDir: cwd, writes: "project",
    userDataPath: state, walletSocketDir: join(home, ".agenc"),
    extraDenied: [join(home, ".config"), join(home, "Library", "Application Support")].flatMap(desktopFolders),
    moved: movedPlaces(env, agent, { home, cwd }),
  };
  const running = new Set<AgentProcess>();
  let closed = false;
  const launch = async (args: string[]) => {
    if (closed) throw new BotError(unavailable);
    assertProjectAllowed(plan);
    const cmd = process.platform === "darwin"
      ? seatbeltCommand(plan, { file, args }, join(cwd, "agenc-outside-agent.sb"))
      : bubblewrapCommand(plan, { file, args });
    for (const item of cmd.files) writeFileSync(join(cwd, item.name), item.content, { mode: 0o600, flag: "wx" });
    // Only the CLI's own local login. No API keys or session environment from the calling bot.
    const path = env.PATH?.split(":").filter(part => isAbsolute(part)).join(":");
    const safe = outsideAgentEnv({ HOME: home, PATH: path, LANG: env.LANG, USER: env.USER,
      LOGNAME: env.LOGNAME, TMPDIR: env.TMPDIR, TERM: "dumb" }, agent);
    for (const name of cmd.unset) delete safe[name];
    const child = spawnPiped(cmd.file, cmd.args, { cwd, env: safe });
    running.add(child);
    child.onExit(() => running.delete(child));
    return child;
  };
  let engine: OutsideAgentEngine;
  if (agent === "codex") {
    engine = new CodexEngine({ cwd, clientVersion, externallySandboxed: false, requireChatGPT: true,
      spawn: () => launch(["-c", "check_for_update_on_startup=false", "-c", "analytics.enabled=false",
        ...chatArgs("codex")]) });
  } else if (agent === "claude-code") {
    engine = new ClaudeEngine({ cwd, spawn: choice => launch([...chatArgs("claude-code", choice),
      "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands", "--permission-prompt-tool", "stdio"]) });
  } else {
    engine = new AcpEngine({ cwd, harness: agent, label: HARNESSES[agent].label, clientVersion, yoloMeta: true,
      spawn: async () => ({ process: await launch(chatArgs(agent)), mcpServers: [] }) });
  }
  const session = engineClient(engine, opts);
  return {
    ask: session.ask,
    close() {
      if (closed) return;
      closed = true;
      session.close();
      for (const child of running) child.kill("SIGKILL");
      try { rmSync(cwd, { recursive: true, force: true }); } catch { /* never repeat a completed turn on cleanup failure */ }
    },
  };
}

// Keep the existing protocol implementations. Only final answer text crosses into the web host.
// Never resolve with partial text on an approval, disconnect or error.
export function engineClient(engine: OutsideAgentEngine, opts: BotOptions): BotClient {
  engine.setPermissionMode?.("default");
  let selected = false;
  let busy = false;
  let stopped = false;
  let fail: (() => void) | undefined;
  async function select() {
    if (selected) return;
    if (opts.model) {
      const catalog = await engine.models();
      const row = catalog.models.find(x => x.id === opts.model);
      if (!row || catalog.capabilities?.setModel === false ||
          (opts.effort && (!row.efforts.includes(opts.effort) || catalog.capabilities?.setEffort === false))) {
        throw new BotError("This CLI does not offer that model and effort. Check its model list.");
      }
      engine.setChoice({ model: opts.model, effort: opts.effort ?? null });
    }
    selected = true;
  }
  return {
    async ask(_chat, text, signal) {
      if (busy || stopped || signal.aborted) throw new BotError(unavailable);
      busy = true;
      try {
        return await new Promise<string>((resolve, reject) => {
          const parts = new Map<string, string>();
          let length = 0;
          let done = false;
          const finish = (error?: Error) => {
            if (done) return;
            done = true;
            off();
            signal.removeEventListener("abort", cancel);
            fail = undefined;
            const reply = [...parts.values()].join("\n\n");
            if (error || !reply.trim()) reject(error ?? new BotError(unavailable));
            else resolve(reply);
          };
          const cancel = () => finish(new BotError("The turn was cancelled."));
          fail = cancel;
          signal.addEventListener("abort", cancel, { once: true });
          const off = engine.onEvent(event => {
            if (event.type === "permission") {
              finish(new BotError("This chat cannot approve tools. Ask a text-only question."));
              engine.answer(event.askId, "deny");
            } else if (event.type === "text_delta" || event.type === "message") {
              const before = parts.get(event.messageId) ?? "";
              const after = event.type === "message" ? event.text : before + event.delta;
              length += after.length - before.length;
              if (length > 262144 || parts.size > 512) return finish(new BotError("The reply is too long."));
              parts.set(event.messageId, after);
            } else if (event.type === "exited") finish(new BotError(unavailable));
            else if (event.type === "turn_completed") finish(event.status === "completed" ? undefined :
              new BotError(event.authRequired ? "Sign in to the selected CLI on this computer." : unavailable));
          });
          void select().then(() => {
            if (!done && !stopped) return engine.send(text);
          }).catch(error => finish(error instanceof OutsideAuthRequired ? new BotError("Sign in to Codex with ChatGPT on this computer.") :
            error instanceof BotError ? error : new BotError(unavailable)));
        });
      } finally { busy = false; }
    },
    close() {
      stopped = true;
      fail?.();
      void engine.stop().catch(() => {});
    },
  };
}
