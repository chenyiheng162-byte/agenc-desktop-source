// Stands in for agenc-market.mjs and service.mjs in the tests of the installer. It keeps the promises that install, update
// and remove rely on: the lock, `run`, `stop`, `status --json`, the connector's handshake and the service's `update-status`.
// `standin.json` beside it says which version it is and how it misbehaves.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = dirname(fileURLToPath(import.meta.url));
const { version, broken, tools } = JSON.parse(readFileSync(join(here, "standin.json"), "utf8"));
const home = process.env.AGENC_MARKET_HOME ?? join(homedir(), ".agenc-market");
const socket = join(home, "run", "bot.sock");
const [command, ...args] = process.argv.slice(2);

function connector() {
  if (broken === "connector") { process.stderr.write("The connector of this version is broken.\n"); process.exit(1); }
  createInterface({ input: process.stdin }).on("line", line => {
    const { id, method } = JSON.parse(line);
    if (id === undefined) return;
    const result = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "agenc-market", version } }
      : { tools: tools.map(name => ({ name, inputSchema: { type: "object" } })) };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  });
}

function run() {
  mkdirSync(join(home, "run"), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(home, "run", "lock.db"));
  try { lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE"); }
  catch { process.stdout.write("AgenC is already running.\n"); process.exit(0); }
  appendFileSync(join(home, "starts.log"), version + "\n");
  if (broken === "run") { process.stderr.write("The wallet service of this version does not open.\n"); process.exit(1); }
  rmSync(socket, { force: true });
  const end = () => {
    rmSync(socket, { force: true });
    lock.close();
    if (!existsSync(join(home, "chat-is-open"))) process.exit(0);
    // A chat that is still open starts it again, quicker than whatever comes next.
    const again = spawn(process.env.AGENC_MARKET_COMMAND, ["run"], { detached: true, stdio: "ignore" });
    again.unref();
    setInterval(() => { if (existsSync(socket) || again.exitCode !== null) process.exit(0); }, 20);
  };
  createServer(client => {
    createInterface({ input: client }).on("line", line => {
      const { id, m } = JSON.parse(line);
      if (id === undefined) return;
      client.write(JSON.stringify({ id, ok: true, r: {} }) + "\n");
      if (m === "stop") {
        // What the test wants to begin in the last second before the end.
        const late = join(home, "late.json");
        if (existsSync(late)) { appendFileSync(join(home, "state", "events.jsonl"), readFileSync(late)); rmSync(late); }
        end();
      }
    });
    client.on("error", () => {});
  }).listen(socket);
  process.once("SIGTERM", end);
}

/** A version whose wallet never opens runs and answers, but it is not ready. */
function status() {
  const running = existsSync(socket);
  process.stdout.write(JSON.stringify(running && existsSync(join(home, "config.json")) ? { setup: true, ready: broken !== "wallet" } : { setup: false }) + "\n");
}

function stop() {
  const client = connect(socket);
  client.once("error", () => process.exit(0));
  client.once("connect", () => client.write('{"hello":1,"as":"cli","v":1}\n{"id":1,"m":"stop","p":{}}\n'));
  client.resume().once("close", () => process.exit(0));
}

/** The wallet service on an empty wallet: its secrets on standard input, then its socket, the hello of both sides, and an overview. */
function serve() {
  const socket = args[args.indexOf("--socket") + 1];
  createInterface({ input: process.stdin }).once("line", line => {
    const { ownerToken } = JSON.parse(line);
    const capabilities = broken === "old service" ? [] : ["owner-guard-v1", "standing-limits-v1", "by-hand-v1", "finality-v1"];
    createServer(client => {
      const say = value => client.write(JSON.stringify(value) + "\n");
      let hello;
      createInterface({ input: client }).on("line", text => {
        const message = JSON.parse(text);
        if (message.nonce) {
          hello = ["agenc-wallet hello proof v1", "server", message.nonce, randomBytes(32).toString("base64url"), message.actAs ?? null, message.events === true];
          say({ hello: 2, nonce: hello[3], proofs: [createHmac("sha256", ownerToken).update(JSON.stringify(hello)).digest("base64url")] });
        } else if (message.proof) say({ hello: 1, ok: true, role: "owner", agentId: null });
        else say({ id: message.id, ok: true, result: { capabilities } });
      });
      client.on("error", () => {});
    }).listen(socket, () => process.stdout.write(JSON.stringify({ socket }) + "\n"));
  }).once("close", () => process.exit(0));
}

if (command === undefined) connector();
else if (command === "run") run();
else if (command === "stop") stop();
else if (command === "status") status();
else if (command === "serve") serve();
else if (command === "--help") process.stdout.write("agenc-wallet\n");
else if (command === "update-status") {
  const word = [join(args[1], "job"), ...(args.includes("--held") ? [join(args[1], "held")] : [])].find(file => existsSync(file));
  process.stdout.write((word ? readFileSync(word, "utf8").trim() : "idle") + "\n");
} else process.exit(2);
