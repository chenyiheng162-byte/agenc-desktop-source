import "../marketRpcVariable.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { resolvePrivateCoreRuntime } from "../privateCoreRuntime.js";
import { NO_MODEL } from "../../shared/web.js";
import {
  canUsePipes, check, commandIsolation, commandNotice, folderProblem, help,
  isolationProblem, lockState, models, noPipes, noProject, options, projectFolder,
  providerSecrets, stateProblem, terminalArgs, webState,
} from "./machine.js";
import { webServer } from "./server.js";
import { botProblem, cliPath, localClient } from "./botClient.js";
import { HostRelay, type BotRoute } from "./botSession.js";
import { eachLine } from "../outsideAgents/pipedProcess.js";
import { botTerminal } from "./botTerminal.js";
import type { Launch } from "./core.js";

const dir = dirname(fileURLToPath(import.meta.url));
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

async function terminal(launch: Launch, args: string[]): Promise<number> {
  if (launch.folderProblem) { console.error(launch.folderProblem); return 1; }
  const provider = models(launch.env)[0]?.provider;
  if (!provider) { console.error(NO_MODEL); return 1; }
  if (!args.length && launch.commandNotice) console.error(launch.commandNotice);
  const question = args.at(-1);
  if (question && providerSecrets(launch.env).some(key => question.includes(key))) {
    console.error("Keep model keys out of questions.");
    return 1;
  }
  // The terminal keeps its TTY. The extra channel tells the CLI to use
  // a foreground Core and ends the session even if this host is killed.
  const child = spawn(launch.node, [launch.cli, ...args], {
    cwd: launch.folder, stdio: ["inherit", "inherit", "inherit", "ipc"],
    env: { ...launch.env, AGENC_DESKTOP_PIPES: "1", AGENC_ONBOARDING: "0", AGENC_WORKSPACE: launch.folder,
      AGENC_PROVIDER: launch.env.AGENC_PROVIDER || provider },
  });
  for (const signal of signals) process.once(signal, () => {
    child.kill(signal);
    setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
  });
  const [code] = await once(child, "close");
  return code ?? 1;
}

async function main(): Promise<number> {
  process.umask(0o077);
  let opts;
  try { opts = options(process.argv.slice(2)); }
  catch { console.error("Check the options with --help."); return 1; }
  if (opts.help) { console.log(help); return 0; }
  const version = () => JSON.parse(readFileSync(join(dir, "build.json"), "utf8")).version as string;
  if (opts.version) { console.log(version()); return 0; }
  const { agent, model, effort } = opts;
  if (opts["list-agents"]) {
    const installed = (["codex", "claude-code", "grok"] as const).filter(name => cliPath(name, process.env));
    console.log("Installed CLI programs (login not checked): " + (installed.join(", ") || "none"));
    console.log("Use --agent host for a bot that speaks JSON Lines over standard input and output.");
    return 0;
  }
  // An explicit bot session talks only to its own client. It has no reason to launch
  // the Core broker or require Unix sockets on a hosted VM.
  let runtime;
  if (!agent) {
    try { runtime = resolvePrivateCoreRuntime({ resourcesPath: dirname(dir) }); }
    catch { /* never fall back to a global installation */ }
  } else {
    const problem = botProblem(opts, process.env);
    if (problem) { console.error(problem); return 1; }
  }
  if (opts.check) return check(opts, runtime);
  const folder = projectFolder(opts.folder);
  if (!folder) { console.error(noProject); return 1; }
  let state, lock;
  try {
    state = webState(process.env);
    lock = lockState(state);
  } catch (error) { console.error(stateProblem(error)); return 1; }
  try {
    const relay = agent === "host" ? new HostRelay(line => process.stdout.write(line + "\n")) : undefined;
    let launch: Launch | (Pick<Launch, "folder" | "env"> & { bot: BotRoute });
    let runTerminal: (args: string[]) => Promise<number>;
    if (agent) {
      if (!relay && !canUsePipes(process.env.LD_LIBRARY_PATH)) { console.error(noPipes); return 1; }
      const route: BotRoute = { selection: { agent, model, effort },
        open: () => agent === "host" ? relay! : localClient({ agent, model, effort }, process.env, state, version()) };
      launch = { folder, env: process.env, bot: route };
      runTerminal = () => botTerminal(route.open, opts.ask);
    } else {
      if (!runtime) { console.error("Check the AgenC Core installation."); return 1; }
      if (!canUsePipes(runtime.nodeLibraryPath)) { console.error(noPipes); return 1; }
      const isolation = commandIsolation(runtime.agencCommand, folder);
      const core = {
        folderProblem: folderProblem(folder) ?? isolationProblem(isolation),
        commandNotice: commandNotice(isolation),
        node: runtime.nodeCommand, cli: runtime.agencCommand, folder, state,
        env: { ...process.env, AGENC_HOME: join(state, "core"),
          ...(runtime.nodeLibraryPath ? { LD_LIBRARY_PATH: runtime.nodeLibraryPath } : {}) },
      };
      launch = core;
      runTerminal = args => terminal({ ...core, commandNotice: commandNotice(isolation, args) }, args);
    }
    const direct = terminalArgs(opts, true);
    if (direct) return await runTerminal(direct);
    let host;
    try { host = webServer(join(dir, "page"), opts.hosts, launch); }
    catch (error) { console.error(stateProblem(error)); return 1; }
    try {
      host.server.listen(opts.port, "127.0.0.1");
      await once(host.server, "listening");
    } catch (error) {
      await host.close();
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        console.error("That port is in use. Choose a different port."); return 1;
      }
      if (relay) { console.error("The bot relay needs a private browser port."); return 1; }
      console.log("This computer blocks a local port. Continuing in the terminal.");
      return await runTerminal(terminalArgs(opts, false)!);
    }
    const address = host.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const print = () => (relay ? process.stderr : process.stdout).write("http://127.0.0.1:" + address.port + "/#" + host.issue() + "\n");
    // Node uses a socket pair for child "pipes". A bot may also start
    // us with fd 0 closed, /dev/null or an ordinary redirected file.
    let input: ReturnType<typeof createInterface> | undefined;
    try {
      const fd = fstatSync(0);
      if (fd.isFIFO() || fd.isSocket() || process.stdin.isTTY) {
        input = createInterface({ input: process.stdin, terminal: false });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBADF") throw error;
    }
    if (relay && !input) {
      await host.close();
      console.error("Keep the bot connected on standard input.");
      return 1;
    }
    const done = new Promise<void>(resolve => {
      for (const signal of signals) process.on(signal, () => resolve());
      input?.once("close", resolve);
      input?.once("error", () => resolve());
      process.stdout.once("error", () => resolve());
    });
    process.on("SIGUSR2", print);
    input?.on("line", line => { if (!line) print(); });
    // An answer is one JSON line. The reader above would cut it at a line separator inside its text.
    if (relay) eachLine(process.stdin, line => relay.receive(line));
    try {
      host.start();
      print();
      await done;
    } finally {
      process.off("SIGUSR2", print);
      input?.close();
      await host.close();
    }
    return 0;
  } finally { lock.close(); }
}

main().then(code => { process.exitCode = code; }, () => {
  console.error("AgenC could not start. Run --check to see what this computer allows.");
  process.exitCode = 1;
});
