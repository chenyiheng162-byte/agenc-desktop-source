// Exercise the installed web host through its public page protocol. No provider or bot is contacted.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const host = resolve(process.argv[2] ?? "out/agenc-web/host.mjs");
const root = mkdtempSync(join(realpathSync(tmpdir()), "agenc-bot-check-"));
const child = spawn(process.execPath, [host, "--agent", "host"], {
  cwd: root, stdio: "pipe", env: { HOME: root, XDG_STATE_HOME: root, PATH: process.env.PATH,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH },
});
const closing = once(child, "close");
const lines = stream => createInterface({ input: stream })[Symbol.asyncIterator]();
const output = lines(child.stdout);
const notices = lines(child.stderr);
const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
let reader;
try {
  let address;
  for await (const line of notices) {
    if (line.startsWith("http://127.0.0.1:")) { address = new URL(line); break; }
  }
  assert.ok(address);
  const { origin } = address;
  const headers = { origin, "content-type": "application/json" };
  const post = async (name, input = {}) => {
    const response = await fetch(origin + "/api/" + name, {
      method: "POST", headers, body: JSON.stringify(input), signal: AbortSignal.timeout(12000),
    });
    assert.equal(response.status, 200);
    return response;
  };
  const pair = await post("pair", { code: address.hash.slice(1) });
  headers.cookie = pair.headers.get("set-cookie").split(";")[0];
  headers["x-agenc-proof"] = (await pair.json()).proof;
  reader = (await post("connect", { takeover: false })).body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  async function event(kind) {
    for (;;) {
      const next = rest.indexOf("\n");
      if (next < 0) {
        const frame = await reader.read();
        assert.ok(!frame.done);
        rest += frame.value;
      } else {
        const line = rest.slice(0, next);
        rest = rest.slice(next + 1);
        if (!line) continue;
        const frame = JSON.parse(line);
        if (frame.kind === kind) return frame;
      }
    }
  }
  headers["x-agenc-page"] = (await event("connected")).lease;
  const state = await (await post("state")).json();
  assert.equal(state.models[0].provider, "host");
  const { id } = await (await post("create", state.models[0])).json();
  await (await post("send", { id, text: "Ping" })).text();
  const question = JSON.parse((await output.next()).value);
  assert.equal(question.kind, "question");
  assert.equal(question.text, "Ping");
  child.stdin.write(JSON.stringify({ kind: "answer", id: question.id, text: "Pong" }) + "\n");
  assert.equal((await event("event")).event.delta, "Pong");
  assert.equal((await event("finished")).code, 0);
  console.log("PASS  Local page and bot relay. Simulated answer only. No model or login tested.");
} catch {
  console.error("FAIL  Could not finish the private page and bot relay test. Check the local port and private state folder.");
  process.exitCode = 1;
} finally {
  await reader?.cancel().catch(() => {});
  child.stdin.end();
  await closing;
  clearTimeout(timer);
  rmSync(root, { recursive: true, force: true });
}
