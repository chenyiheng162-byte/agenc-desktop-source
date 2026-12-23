/**
 * The wallet service as a child of the background part. The keys live only there. It gets its secrets as one line on
 * stdin, and it ends when that pipe closes, so it never outlives this process.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { connectWallet, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { WalletEvent } from "../../../../vendor/agenc-wallet/protocol.js";
import { connectionSecrets, hideConnection } from "../../../market/marketConnection.js";
import { ofDisk } from "../answers.js";
import { BotFailure, type BotConfig, type BotPaths } from "../contract.js";

/** An open wallet service with its two kinds of connection. */
export interface WalletLink {
  /** The owner's connection. With the guard on, the service refuses everything on it that spends or widens. */
  readonly owner: WalletClient;
  /** The bot's own connection. It can do what an agent may, as this one agent. */
  agent(agentId: string): Promise<WalletClient>;
  /** Resolves once the service or a connection is gone. Everything on this link fails from then on. */
  readonly down: Promise<string>;
  close(): Promise<void>;
}

export interface WalletStart {
  paths: BotPaths;
  network: BotConfig["network"];
  /** Base64, 32 bytes: secret/machine.key. */
  unlockSecret: string;
  onEvent(event: WalletEvent): void;
  log(line: string): void;
}
export type OpenWallet = (start: WalletStart) => Promise<WalletLink>;

export interface ServiceCommand {
  /** Everything before "serve": the program and what loads the service. */
  argv: readonly string[];
  /** More fields of the start-up line: the job program, the marketplace's stores, the Solana connection. */
  line?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
  readyMs?: number;
}

/** Nothing of a chat, a login or another program reaches the wallet service. */
function serviceEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"]
    .flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
  return { HOME: homedir(), ...kept, ...extra };
}

function firstLine(child: ChildProcess, limitMs: number, safe: (said: string) => string): Promise<{ socket: string; mainAddress: string }> {
  return new Promise((resolve, reject) => {
    let seen = "";
    let said = "";
    const end = (error?: Error) => {
      clearTimeout(timer);
      child.stdout!.off("data", read);
      child.off("exit", exited);
      child.off("error", end);
      if (error) reject(error);
    };
    const read = (part: Buffer) => {
      seen += part.toString("utf8");
      const at = seen.indexOf("\n");
      if (at < 0) return;
      end();
      child.stdout!.resume();
      try { resolve(JSON.parse(seen.slice(0, at))); } catch { reject(new BotFailure("failed", "The wallet service gave an answer AgenC does not know.")); }
    };
    // Its last line on stderr is a sentence for people.
    child.stderr!.on("data", (part: Buffer) => { said = (said + part.toString("utf8")).slice(-2000); });
    // Ended from outside, such as on a computer that is short of memory: that is no fault of its own, and it is started again.
    const exited = (_code: number | null, signal: NodeJS.Signals | null) => {
      const last = said.trim().split("\n").at(-1)!;
      end(signal ? new BotFailure("starting", "The wallet service was ended while it started.", "later") : ofDisk(last) ?? new BotFailure("failed", safe(last) || "The wallet service did not start."));
    };
    const timer = setTimeout(() => end(new BotFailure("starting", "The wallet service is still starting.", "later")), limitMs);
    child.stdout!.on("data", read);
    child.once("exit", exited);
    child.once("error", end);
  });
}

export function openService(command: ServiceCommand): OpenWallet {
  // The owner's own connection can hold a key. No line of the log and no sentence for people carries it.
  const hidden = typeof command.line?.rpcUrl === "string" ? connectionSecrets(command.line.rpcUrl) : [];
  const safe = (said: string) => hideConnection(said, hidden);
  return async ({ paths, network, unlockSecret, onEvent, log }) => {
    const [program, ...before] = command.argv;
    // Left by a killed service. Its own lock keeps a second one out, not this file.
    if (existsSync(paths.walletSocket)) try { unlinkSync(paths.walletSocket); } catch { /* the service says why */ }
    const child = spawn(program!, [...before, "serve", "--network", network, "--data-dir", paths.wallet, "--socket", paths.walletSocket],
      { cwd: paths.home, env: serviceEnv(command.env), stdio: ["pipe", "pipe", "pipe"] });
    const clients = new Set<WalletClient>();
    let gone!: (reason: string) => void;
    let ended = false;
    const down = new Promise<string>(resolve => { gone = reason => { ended = true; resolve(reason); }; });
    const exited = new Promise<void>(resolve => child.once("exit", (code, signal) => {
      gone(`the wallet service ended (${signal ?? code})`);
      resolve();
    }));
    child.stdin!.on("error", () => { /* it ended: `down` says so */ });
    const close = async () => {
      gone("closed");
      for (const client of clients) client.close();
      child.stdin!.end();
      const hard = setTimeout(() => child.kill("SIGKILL"), 20_000);
      try { await exited; } finally { clearTimeout(hard); }
    };
    const ownerToken = randomBytes(32).toString("hex");
    try {
      child.stdin!.write(JSON.stringify({ ...command.line, unlockSecret, ownerToken, owner: { guard: true } }) + "\n");
      const ready = await firstLine(child, command.readyMs ?? 60_000, safe);
      let line = "";
      child.stderr!.on("data", (part: Buffer) => {
        line += part.toString("utf8");
        for (let at = line.indexOf("\n"); at >= 0; at = line.indexOf("\n")) {
          log("wallet: " + safe(line.slice(0, at)));
          line = line.slice(at + 1);
        }
        line = line.slice(-4000);
      });
      const open = async (options: { actAs?: string; onEvent?: typeof onEvent }) => {
        const client = await connectWallet({ socketPath: ready.socket, token: ownerToken, ...options,
          onClose: reason => { if (!ended) gone("a connection to the wallet service ended: " + reason); } });
        clients.add(client);
        return client;
      };
      const owner = await open({ onEvent });
      return { owner, down, close, agent: agentId => open({ actAs: agentId }) };
    } catch (error) {
      child.kill("SIGKILL");
      await exited;
      throw error;
    }
  };
}
