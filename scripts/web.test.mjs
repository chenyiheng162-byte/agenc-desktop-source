// npm run build:web, then run with Node. Set CLOUD_VM to cloud-vm.py on Linux.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fixture, web } from "./web-fixture.mjs";

const testKey = "test-key-not-for-the-page";
const profiles = process.env.CLOUD_VM ? ["V1", "V2-bind", "V2"] : [undefined];
test("the built host uses only Node and the shipped page has no inline script", () => {
  const host = readFileSync(join(web, "host.mjs"), "utf8");
  // The module and its parts, by their exact names: "Electron" is also a folder an outside agent may not read.
  assert.ok(!/\belectron(?:\/|["'])|ipcMain|BrowserWindow|ipcRenderer/.test(host));
  const html = readFileSync(join(web, "page/index.html"), "utf8");
  assert.match(html, /script [^>]*src=/);
  assert.doesNotMatch(html, /<script[^>]*>\s*[^<\s]/);
  assert.equal(JSON.parse(readFileSync(join(web, "build.json"))).schemaVersion, 1);
});

function raw(url, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { path, headers }, res => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end();
  });
}

function browser(address) {
  const url = new URL(address);
  const origin = url.origin;
  const code = url.hash.slice(1);
  const headers = { origin, "content-type": "application/json" };
  let reader;
  let buffer = "";
  async function post(name, body, extra) {
    return fetch(origin + "/api/" + name, { method: "POST", headers: { ...headers, ...extra },
      body: JSON.stringify(body), signal: AbortSignal.timeout(18_000) });
  }
  async function call(name, body = {}) {
    const res = await post(name, body);
    assert.equal(res.status, 200, name + " returned " + res.status);
    const text = await res.text();
    assert.ok(!text.includes(code) && !text.includes(testKey));
    return JSON.parse(text);
  }
  async function event(kind, alternate) {
    for (;;) {
      const n = buffer.indexOf("\n");
      if (n >= 0) {
        const line = buffer.slice(0, n);
        buffer = buffer.slice(n + 1);
        assert.ok(!line.includes(testKey) && !line.includes(code));
        if (!line) continue;
        const value = JSON.parse(line);
        if (value.kind === kind || value.kind === alternate) return value;
        if (value.kind === "finished" || value.kind === "replaced") throw new Error("Missing " + kind);
      } else {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Stream ended before " + kind);
        buffer += chunk.value;
      }
    }
  }
  async function pair() {
    const res = await post("pair", { code });
    assert.equal(res.status, 200);
    const cookie = res.headers.get("set-cookie");
    assert.ok(cookie.includes("HttpOnly") && cookie.includes("SameSite=Strict"));
    headers.cookie = cookie.split(";")[0];
    headers["x-agenc-proof"] = (await res.json()).proof;
  }
  async function connect(takeover = false) {
    const res = await post("connect", { takeover });
    assert.equal(res.status, 200);
    reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    headers["x-agenc-page"] = (await event("connected")).lease;
  }
  async function ready() {
    for (let n = 0; n < 100; n++) {
      const state = await call("state");
      if (state.core === "ready") return state;
      await delay(50);
    }
    throw new Error("Core did not start");
  }
  return { origin, headers, code, call, post, pair, connect, ready, event, disconnect: () => reader.cancel() };
}

for (const profile of profiles) test((profile || "local") + " serves one browser, streams and revokes approvals", { timeout: 40_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start([], profile);
  const page = browser(await host.line());
  const html = await fetch(page.origin);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("referrer-policy"), "no-referrer");
  assert.match(html.headers.get("content-security-policy"), /script-src 'self';/);
  assert.ok(!html.headers.has("access-control-allow-origin"));
  assert.equal(await raw(page.origin, "/", { host: "other.test" }), 403);
  assert.equal(await raw(page.origin, "/", { origin: "https://other.test" }), 403);
  assert.equal(await raw(page.origin, "/../host.mjs"), 404);
  assert.equal(await raw(page.origin, "/%2e%2e/host.mjs"), 404);
  assert.equal(await raw(page.origin, "/?code=bad"), 404);
  assert.equal((await page.post("pair", { code: page.code }, { origin: "http://127.0.0.1:1" })).status, 403);
  await page.pair();
  assert.equal((await page.post("pair", { code: page.code })).status, 403);
  assert.equal((await page.post("connect", { takeover: true }, { origin: "null" })).status, 403);
  await page.connect();
  const state = await page.ready();
  assert.equal(state.folder, box.folder);
  assert.equal(state.models[0].provider, "openai");
  assert.equal((await page.post("state", {}, { origin: "http://localhost:1234" })).status, 403);
  assert.equal((await page.post("connect", { takeover: false })).status, 409);
  assert.equal((await page.post("send", { id: "s", text: "x".repeat(300_000) })).status, 413);
  assert.equal((await page.post("files", { query: "../etc" })).status, 400);
  assert.deepEqual(await page.call("files", { query: "notes" }), ["notes.txt"]);
  assert.equal((await page.call("jobs"))[0].reward, "1.00 USDC");
  assert.ok(!(await page.post("session.terminate", {})).ok);
  assert.ok(!(await page.post("create", { provider: "unconfigured", model: "custom" })).ok);
  const { id } = await page.call("create", state.models[0]);
  assert.equal((await page.call("state")).chats[0].id, id);
  await page.call("model", { id, ...state.models[1] });
  const send = async text => page.call("send", { id, text });
  await send("hello");
  assert.equal((await page.event("event")).event.delta, "Working ");
  assert.equal((await page.event("event")).event.delta, "Answer for hello");
  assert.equal((await page.event("finished")).code, 0);
  assert.match(JSON.stringify(await page.call("open", { id })), /Answer for hello/);
  await send("wait");
  await page.event("event");
  assert.ok(!(await page.post("model", { id, ...state.models[0] })).ok);
  await page.call("stop", { id });
  assert.equal((await page.event("finished")).code, 130);
  for (const allow of [true, false]) {
    await send("tool");
    const { pendingId } = (await page.event("permission")).permission;
    await page.call("decide", { pendingId, allow });
    assert.ok(!(await page.post("decide", { pendingId, allow })).ok);
    assert.equal((await page.event("event")).event.delta, allow ? "Allowed" : "Denied");
    await page.event("finished");
  }
  await send("tool");
  const stale = (await page.event("permission")).permission.pendingId;
  host.child.stdin.write("\n");
  const other = browser(await host.line());
  await other.pair();
  assert.equal((await other.post("connect", { takeover: false })).status, 409);
  await other.connect(true);
  await page.event("replaced");
  assert.equal((await page.post("state", {})).status, 403);
  assert.ok(!(await other.post("decide", { pendingId: stale, allow: true })).ok);
  const previous = { ...other.headers };
  await other.disconnect();
  await delay(100);
  await other.connect(true);
  assert.equal((await other.post("state", {}, previous)).status, 403);
  await other.call("send", { id, text: "tool" });
  const current = (await other.event("permission")).permission.pendingId;
  assert.ok(!(await other.post("decide", { pendingId: stale, allow: true })).ok);
  await other.call("decide", { pendingId: current, allow: false });
  await other.event("finished");
  await other.call("send", { id, text: "exit" });
  while ((await other.call("state")).core !== "stopped") await delay(50);
  await other.call("restart");
  await other.ready();
  assert.match(JSON.stringify(await other.call("open", { id })), /Answer for hello/);
  await other.call("send", { id, text: "exit" });
  while ((await other.call("state")).core !== "stopped") await delay(50);
  await other.call("restart");
  await other.ready();
  assert.match(JSON.stringify(await other.call("open", { id })), /Answer for hello/);
  host.child.stdin.end();
  assert.equal(await host.ended, 0);
  assert.ok(existsSync(join(box.root, "agenc-desktop-web/core/test.closed")));
  assert.ok(!host.errors().includes(page.code) && !host.errors().includes(testKey));
});

test("no key still permits Market, exclusive lock survives a crash and signals close Core", { timeout: 20_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start([], undefined, true);
  const page = browser(await host.line());
  await page.pair();
  await page.connect();
  assert.deepEqual((await page.ready()).models, []);
  assert.equal((await page.call("jobs")).length, 1);
  assert.equal(await box.start().ended, 1);
  host.child.kill("SIGKILL");
  await host.ended;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const next = box.start();
    const browser2 = browser(await next.line());
    await browser2.pair();
    await browser2.connect();
    await browser2.ready();
    const pid = Number(readFileSync(join(box.root, "agenc-desktop-web/core/test.pid")));
    next.child.kill(signal);
    assert.equal(await next.ended, 0);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  }
});

test("terminal fallback, --ask and check on each machine", { timeout: 30_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  for (const profile of process.env.CLOUD_VM ? [...profiles, "V3", "--pair V2"] : [undefined]) {
    const probe = box.start(["--check"], profile);
    const points = [];
    for (let i = 0; i < 8; i++) points.push(await probe.line());
    assert.match(points[1], profile === "V1" || !profile ? /Local sockets: available/ : /Local sockets: unavailable/);
    assert.match(points[2], profile === "V3" ? /unavailable/ : /available/);
    assert.match(points[7], profile === "V3" ? /terminal/ : profile === "--pair V2" ? /pipes.*use/i : /browser/);
    assert.equal(await probe.ended, profile === "--pair V2" ? 1 : 0);
  }
  const v3 = process.env.CLOUD_VM && "V3";
  const terminal = box.start(v3 ? [] : ["--terminal"], v3);
  if (v3) assert.match(await terminal.line(), /terminal/);
  assert.equal(await terminal.line(), "Terminal ready");
  terminal.child.stdin.write("hello\n");
  assert.equal(await terminal.line(), "Answer for hello");
  terminal.child.stdin.end();
  assert.equal(await terminal.ended, 0);
  const ask = box.start(["--ask", "one $question"], v3);
  assert.equal(await ask.line(), "Answer for one $question");
  assert.equal(await ask.ended, 0);
});

test("every shipped page asset is served with an exact name and no query", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start();
  const { origin } = browser(await host.line());
  const { readdirSync } = await import("node:fs");
  for (const asset of readdirSync(join(web, "page/assets"))) {
    assert.equal(await raw(origin, "/assets/" + asset), 200, asset);
    assert.equal(await raw(origin, "/assets/" + asset + "?bad"), 404);
  }
  assert.equal(await raw(origin, "/assets/x..js"), 404);
  assert.equal(await raw(origin, "/assets/%2e%2e/host.mjs"), 404);
  host.child.stdin.end();
  assert.equal(await host.ended, 0);
});

test("background input stays open for signals and USR2 replaces the code", { timeout: 8000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start([], undefined, false, "ignore");
  const first = browser(await host.line());
  await delay(350);
  assert.equal(host.child.exitCode, null);
  host.child.kill("SIGUSR2");
  const page = browser(await host.line());
  assert.equal(first.origin, page.origin);
  assert.equal((await first.post("pair", { code: first.code })).status, 403);
  await page.pair();
  await page.connect();
  await page.ready();
  host.child.kill("SIGTERM");
  assert.equal(await host.ended, 0);
});

test("a split credential never reaches the transcript", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start();
  const page = browser(await host.line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "echo" });
  let text = "";
  for (let i = 0; i < 3; i++) text += (await page.event("event")).event.delta;
  assert.equal(text, "Working [hidden]");
});

test("a long UTF-8 reply reaches a reading browser intact", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "large" });
  await page.event("event");
  assert.equal((await page.event("event")).event.delta.length, 4_400_000);
  assert.equal((await page.event("event")).event.delta, "[hidden]end");
  assert.equal((await page.event("finished")).code, 0);
});

test("--ask selects a configured provider or gives the key guidance", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const ask = box.start(["--ask", "Hello"]);
  assert.equal(await ask.ended, 0);
  const missing = box.start(["--ask", "Hello"], undefined, true);
  assert.equal(await missing.ended, 1);
  assert.match(missing.errors(), /OPENAI_API_KEY/);
});

test("rejects a credential before saving the chat title or sending to Core", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  assert.equal((await page.post("send", { id, text: "My key " + testKey })).status, 400);
  assert.equal((await page.call("state")).chats[0].title, "New chat");
});

test("--check notices an unwritable or corrupt chat index before serving a page", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start();
  await host.line();
  host.child.stdin.end();
  await host.ended;
  const file = join(box.root, "agenc-desktop-web/chats.db");
  chmodSync(file, 0o400);
  if (process.getuid?.() !== 0) await stateFailure(box, /cannot write.*XDG_STATE_HOME/i);
  chmodSync(file, 0o600);
  writeFileSync(file, "broken database");
  await stateFailure(box, /cannot read.*XDG_STATE_HOME/i);
});

test("--check fails for a busy preview port just like startup", async t => {
  const box = await fixture();
  const other = await fixture();
  t.after(() => Promise.all([box.close(), other.close()]));
  const { port } = new URL(await other.start().line());
  assert.equal(await box.start(["--port", port]).ended, 1);
  assert.equal(await box.start(["--check", "--port", port]).ended, 1);
});

test("--check reports a full state volume even when the lock already exists", async t => {
  const box = await fixture();
  t.after(() => box.close());
  assert.equal(await box.start(["--check"]).ended, 0);
  writeFileSync(join(box.root, "test.disk-full"), "");
  await stateFailure(box, /no free space.*free up/i);
});

test("approvals show only public handles and expire on stop, model change and restart", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start();
  const page = browser(await host.line());
  await page.pair();
  await page.connect();
  const { models } = await page.ready();
  const { id } = await page.call("create", models[0]);
  const ask = async () => {
    await page.call("send", { id, text: "tool" });
    return (await page.event("permission")).permission;
  };
  const old = await ask();
  assert.ok(!JSON.stringify(old).includes("private-handle"));
  assert.equal(old.requestId, old.pendingId);
  await page.call("stop", { id });
  await page.event("finished");
  await page.call("model", { id, ...models[1] });
  const next = await ask();
  const stale = pendingId => page.post("decide", { pendingId, allow: true });
  assert.equal((await stale(old.pendingId)).status, 409);
  const pid = Number(readFileSync(join(box.root, "agenc-desktop-web/core/test.pid")));
  process.kill(pid, "SIGKILL");
  while ((await page.call("state")).core !== "stopped") await delay(50);
  await page.call("restart");
  await page.ready();
  const live = await ask();
  assert.equal((await stale(next.pendingId)).status, 409);
  await page.call("decide", { pendingId: live.pendingId, allow: false });
  await page.event("finished");
});

test("declines a tool whose exact input cannot be displayed", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "private" });
  await page.event("event");
  const event = await page.event("permission", "event");
  assert.equal(event.event?.delta, "Denied");
});

test("a reconnect waits for a slow cancellation before offering the saved chat", { timeout: 12_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "hello" });
  await page.event("finished");
  await page.call("send", { id, text: "slow cancel" });
  await page.event("event");
  await page.disconnect();
  await page.connect(true);
  const state = await page.call("state");
  assert.equal(state.chats[0].id, id);
  assert.equal((await page.post("open", { id })).status, 409);
  assert.equal(state.core, "finishing");
  writeFileSync(join(box.root, "agenc-desktop-web/core/finish-cancel"), "");
  assert.equal((await page.event("core")).status, "ready");
  const transcript = await page.call("open", { id });
  assert.match(JSON.stringify(transcript), /Answer for hello/);
  await page.call("send", { id, text: "next" });
  assert.equal((await page.event("finished")).code, 0);
});

test("a vanished page cannot leave a turn stuck before turn_started", { timeout: 12_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "stall" });
  await page.disconnect();
  await page.connect(true);
  for (let n = 0; n < 70 && (await page.call("state")).core !== "stopped"; n++) await delay(100);
  assert.equal((await page.call("state")).core, "stopped");
  await page.call("restart");
  await page.ready();
  await page.call("send", { id, text: "after" });
  assert.equal((await page.event("finished")).code, 0);
});

test("--ask never forwards a configured key in the question to Core", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const ask = box.start(["--ask", "Explain " + testKey]);
  assert.equal(await ask.ended, 1);
  assert.match(ask.errors(), /key/i);
  assert.ok(!ask.errors().includes(testKey));
});

test("--check explains why terminal chat cannot start without a key", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const probe = box.start(["--check", "--terminal"], undefined, true);
  for (let i = 0; i < 7; i++) await probe.line();
  assert.match(await probe.line(), /terminal.*key/i);
  assert.equal(await probe.ended, 0);
});

test("short model placeholders stay usable in --ask, page replies and approvals", async t => {
  const box = await fixture(process.execPath, "ollama");
  t.after(() => box.close());
  const ask = box.start(["--ask", "ollama list"]);
  assert.equal(await ask.ended, 0);
  assert.equal(await ask.line(), "Answer for ollama list");
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "ollama list" });
  await page.event("event");
  assert.equal((await page.event("event")).event.delta, "Answer for ollama list");
  await page.event("finished");
  await page.call("send", { id, text: "private" });
  await page.event("event");
  const { permission } = await page.event("permission", "event");
  assert.equal(permission?.input.content, "ollama");
  await page.call("decide", { pendingId: permission.pendingId, allow: true });
  assert.equal((await page.event("event")).event.delta, "Allowed");
  await page.event("finished");
});

test("page prefixes arrive before other blocks, tool steps, messages, approvals and finish", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "blocks" });
  const received = [];
  for (;;) {
    const next = await page.event("event", "permission");
    if (next.kind === "permission") {
      await page.call("decide", { pendingId: next.permission.pendingId, allow: false });
      break;
    }
    const { type, delta } = next.event;
    if (delta === undefined) received.push([type]);
    else if (received.at(-1)?.[0] === type) received.at(-1)[1] += delta;
    else received.push([type, delta]);
  }
  assert.deepEqual(received, [
    ["text_delta", "Working [hidden] Wait"], ["reasoning", "Inspect"], ["plan_update", "Edit"],
    ["tool_call"], ["text_delta", "First"], ["message_committed"], ["text_delta", "Next"],
  ]);
  let last = "";
  for (;;) {
    const next = await page.event("event", "finished");
    if (next.kind === "finished") break;
    last += next.event.delta;
  }
  assert.equal(last, "Last");
});

test("zero blocks with no reported size allow --check and startup", async t => {
  const box = await fixture();
  t.after(() => box.close());
  writeFileSync(join(box.root, "test.disk-unknown"), "");
  assert.equal(await box.start(["--check"]).ended, 0);
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  await page.ready();
});

test("the page can apply a held suffix without replaying the original event id", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const { id } = await page.call("create", (await page.ready()).models[0]);
  await page.call("send", { id, text: "identified" });
  const seen = new Set();
  let text = "";
  for (;;) {
    const next = await page.event("event", "finished");
    if (next.kind === "finished") break;
    const { messageId, eventId, delta } = next.event;
    if (messageId !== "m") continue;
    if (eventId) {
      assert.ok(!seen.has(eventId), "the transcript rejects duplicate event identities");
      seen.add(eventId);
    }
    text += delta;
  }
  assert.equal(text, "Wait");
  assert.ok(seen.has("chunk-1"));
});

async function stateFailure(box, reason) {
  const probe = box.start(["--check"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await probe.line());
  assert.equal(await probe.ended, 1);
  assert.equal(lines[4], "State folder: unavailable");
  const host = box.start();
  host.child.stdin.end();
  assert.equal(await host.ended, 1);
  const message = host.errors().trim();
  assert.match(message, reason);
  assert.ok(lines[7].endsWith(message));
  for (const text of [...lines, message]) {
    assert.ok(!text.includes(testKey) && !/chats\.db|web\.lock|\n/.test(text));
  }
  return message;
}

test("default state skips a group-writable .local and leaves it alone", async t => {
  const box = await fixture();
  t.after(() => box.close());
  delete box.homes.XDG_STATE_HOME;
  const local = join(box.root, ".local");
  chmodSync(box.root, 0o750);
  mkdirSync(local);
  chmodSync(local, 0o775);
  assert.equal(await box.start(["--check"]).ended, 0);
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  await page.ready();
  assert.equal(statSync(join(box.root, ".agenc-desktop-web")).mode & 0o777, 0o700);
  assert.equal(statSync(local).mode & 0o777, 0o775);
  assert.ok(!existsSync(join(local, "state")));
});

test("unsafe home and XDG parents get the exact quoted chmod command", async t => {
  const box = await fixture();
  t.after(() => box.close());
  delete box.homes.XDG_STATE_HOME;
  chmodSync(box.root, 0o775);
  const home = await stateFailure(box, /Others can write/);
  assert.ok(home.endsWith("chmod go-w -- '" + box.root + "'"));
  assert.equal(statSync(box.root).mode & 0o777, 0o775);
  chmodSync(box.root, 0o750);
  const parent = join(box.root, "bot's state");
  mkdirSync(parent);
  chmodSync(parent, 0o775);
  box.homes.XDG_STATE_HOME = join(parent, "nested");
  const xdg = await stateFailure(box, /Others can write/);
  assert.ok(xdg.endsWith("chmod go-w -- '" + box.root + "/bot'\\''s state'"));
  assert.ok(!existsSync(box.homes.XDG_STATE_HOME));
});

test("unsafe folder diagnostics do not embed a credential in a command", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.XDG_STATE_HOME = join(box.root, testKey);
  mkdirSync(box.homes.XDG_STATE_HOME);
  chmodSync(box.homes.XDG_STATE_HOME, 0o775);
  await stateFailure(box, /chmod go-w -- "\$XDG_STATE_HOME"/);
});

test("a second start and check identify the open session", async t => {
  const box = await fixture();
  t.after(() => box.close());
  await box.start().line();
  await stateFailure(box, /Another session is open\. Close/i);
});

test("the browser checker reports the error without the address, key or stack", async () => {
  const { runInNewContext } = await import("node:vm");
  const script = readFileSync(new URL("./check-web-page.cjs", import.meta.url), "utf8");
  const failure = new Error("ERR_CONNECTION_REFUSED loading http://127.0.0.1:4141/#" + "a".repeat(43) +
    " " + testKey + "\n    at /private/project/file.cjs:12");
  const app = { setPath() {}, commandLine: { appendSwitch() {} }, on() {}, quit() {},
    whenReady: () => Promise.reject(failure) };
  const proc = { env: { OPENAI_API_KEY: testKey } };
  let output = "";
  await runInNewContext(script, {
    process: proc, console: { error: (...args) => { output += args.join(" "); } },
    require: name => name === "electron" ? { app } : name === "node:fs" ? { mkdtempSync: () => "unused" }
      : process.getBuiltinModule(name),
  });
  assert.equal(proc.exitCode, 1);
  assert.match(output, /initialization.*ERR_CONNECTION_REFUSED/);
  assert.ok(!output.includes(testKey) && !/127\.0\.0\.1|aaaa|file\.cjs/.test(output));
});

test("check reports command isolation and explains what to do in the home folder", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.HOME = box.folder;
  const check = box.start(["--check"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.match(lines[6], /^Commands: /);
  assert.match(lines[7], /--folder/);
  for (const args of [["--ask", "hello"], ["--terminal"]]) {
    const attempt = box.start(args);
    attempt.child.stdin.end();
    assert.equal(await attempt.ended, 1);
    assert.match(attempt.errors(), /--folder/);
  }
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const state = await page.ready();
  assert.match(state.folderProblem, /--folder/);
  assert.notEqual((await page.post("create", state.models[0])).status, 200);
});

test("an unresolvable project gives the same next step at startup and in --check", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const folder = join(box.root, "loop");
  symlinkSync(folder, folder);
  const app = box.start(["--folder", folder]);
  assert.equal(await app.ended, 1);
  assert.match(app.errors(), /--folder/);
  const check = box.start(["--check", "--folder", folder]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(await check.ended, 1);
  assert.ok(lines[7].endsWith(app.errors().trim()));
});

test("the project cannot contain the unpacked Linux launcher", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.HOME = box.folder;
  const check = box.start(["--check", "--folder", box.root]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(await check.ended, 1);
  assert.match(lines[7], /outside.*--folder/i);
});

test("check, page and terminal describe Landlock and read-only commands alike", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.PATH = box.root;
  const check = box.start(["--check"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(await check.ended, 0);
  const redirected = box.start(["--check", "--terminal"]);
  const output = [];
  for (let i = 0; i < 8; i++) output.push(await redirected.line());
  assert.equal(await redirected.ended, 0);
  const terminal = box.start(["--terminal"]);
  terminal.child.stdin.end();
  assert.equal(await terminal.ended, 0);
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const state = await page.ready();
  assert.match(lines[6], /Landlock.*read-only.*asks/i);
  assert.match(output[6], /Landlock.*read-only.*interactive terminal/i);
  assert.doesNotMatch(output[6], /asks before/);
  assert.equal(terminal.errors().trim(), output[6]);
  assert.equal(state.commandNotice, lines[6]);
  await page.disconnect();
});

test("check explains where to approve a command that --ask cannot run", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.PATH = box.root;
  box.homes.AGENC_DISABLE_LANDLOCK_FALLBACK = "1";
  const check = box.start(["--check", "--ask", "hello"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(await check.ended, 0);
  assert.match(lines[6], /no isolation.*--ask.*--terminal/i);
  assert.doesNotMatch(lines[6], /asks before/);
});

test("check fails if the process broker cannot start", async t => {
  const box = await fixture();
  t.after(() => box.close());
  writeFileSync(join(box.root, "test.broken-broker"), "");
  const check = box.start(["--check"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(await check.ended, 1);
  assert.match(lines[6], /cannot run/i);
  assert.match(lines[7], /broker/i);
});

test("no isolation permits chat with an explicit warning and requires a working broker", async t => {
  const box = await fixture();
  t.after(() => box.close());
  box.homes.PATH = box.root;
  box.homes.AGENC_DISABLE_LANDLOCK_FALLBACK = "1";
  const notice = "Commands: no isolation on this computer. AgenC asks before every command.";
  const check = box.start(["--check"]);
  const lines = [];
  for (let i = 0; i < 8; i++) lines.push(await check.line());
  assert.equal(lines[6], notice);
  assert.match(lines[7], /browser/);
  assert.equal(await check.ended, 0);
  const page = browser(await box.start().line());
  await page.pair();
  await page.connect();
  const state = await page.ready();
  assert.equal(state.commandNotice, notice);
  assert.equal(state.folderProblem, undefined);
  assert.equal((await page.post("create", state.models[0])).status, 200);
  await page.disconnect();
});

function forwarded(address, host, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = request(address, {
      method: body ? "POST" : "GET", path, headers: { host, "content-type": "application/json", ...headers },
    }, resolve);
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("a refused address gets a fixed 403 explanation", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start([]).line());
  const res = await forwarded(page.origin, "other.test:8080", "/");
  assert.equal(res.statusCode, 403);
  let text = "";
  for await (const chunk of res) text += chunk;
  assert.equal(text.trim(), "This address is not allowed. Start AgenC again with --allow-host and its name.");
});

for (const name of ["127.0.0.1", "localhost"]) test("SSH forwarding to " + name + " requires its own origin", async t => {
  const box = await fixture();
  t.after(() => box.close());
  const page = browser(await box.start([]).line());
  const host = name + ":8080";
  const origin = "http://" + host;
  const get = await forwarded(page.origin, host, "/");
  get.resume();
  assert.equal(get.statusCode, 200);
  const pair = headers => forwarded(page.origin, host, "/api/pair", headers, { code: page.code });
  for (const headers of [{}, { origin: "http://" + name + ":8081" }, { origin: "https://other.test" }]) {
    const res = await pair(headers);
    res.resume();
    assert.equal(res.statusCode, 403);
  }
  const res = await pair({ origin });
  assert.equal(res.statusCode, 200);
  let text = "";
  for await (const chunk of res) text += chunk;
  const cookie = res.headers["set-cookie"][0].split(";")[0];
  const stream = await forwarded(page.origin, host, "/api/connect",
    { origin, cookie, "x-agenc-proof": JSON.parse(text).proof }, { takeover: false });
  try { assert.equal(stream.statusCode, 200); } finally { stream.destroy(); }
});

test("a VM bot can answer on stdio without a key, stale IDs, tools or Core", { timeout: 20_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  const host = box.start(["--agent", "host"], undefined, true);
  for (let i = 0; i < 160 && !host.errors().includes("/#"); i++) await delay(25);
  const address = host.errors().split("\n").find(line => line.startsWith("http://127.0.0.1:"));
  assert.ok(address, "Missing private link");
  const page = browser(address);
  await page.pair();
  await page.connect();
  const state = await page.ready();
  assert.deepEqual(state.models, [{ provider: "host", model: "Connected bot" }]);
  assert.notEqual((await page.post("create", { provider: "codex", model: "unlisted" })).status, 200);
  const { id } = await page.call("create", state.models[0]);
  const ask = async text => {
    await page.call("send", { id, text });
    const frame = JSON.parse(await host.line());
    assert.deepEqual(Object.keys(frame).sort(), ["chat", "id", "kind", "text"]);
    assert.equal(frame.kind, "question");
    assert.equal(frame.chat, id);
    assert.equal(frame.text, text);
    return frame.id;
  };
  const one = await ask("hello\nsegunda línea");
  host.child.stdin.write('not a frame\n{"kind":"answer","id":"bad","text":"stale"}\n');
  // JSON leaves U+2028 as it is inside a text. It does not end the line.
  host.child.stdin.write(JSON.stringify({ kind: "answer", id: one, text: "one\u2028answer" }) + "\n");
  assert.equal((await page.event("event")).event.delta, "one\u2028answer");
  assert.equal((await page.event("finished")).code, 0);
  assert.deepEqual((await page.call("open", { id })).entries.map(x => x.text), ["hello\nsegunda línea", "one\u2028answer"]);
  const two = await ask("cancel me");
  host.child.stdin.write(JSON.stringify({ kind: "answer", id: one, text: "late" }) + "\n");
  await page.call("stop", { id });
  assert.deepEqual(JSON.parse(await host.line()), { kind: "cancel", id: two });
  assert.equal((await page.event("finished")).code, 130);
  await page.disconnect();
  host.child.stdin.end();
  assert.equal(await host.ended, 0);
});

test("bot flags never silently fall through to a paid API provider", { timeout: 20_000 }, async t => {
  const box = await fixture();
  t.after(() => box.close());
  for (const args of [["--agent", "/tmp/custom"], ["--model", "example"], ["--agent", "host", "--terminal"],
      ["--agent", "codex", "--agent", "grok"], ["--agent", "codex", "--effort", "max"]]) {
    const host = box.start(args);
    assert.equal(await host.ended, 1);
    assert.match(host.errors(), /Check the options/);
  }
});

for (const [agent, file] of [["codex", "codex"], ["grok", "grok"], ["claude-code", "claude"]]) {
  test("packaged --ask with a confined simulated " + agent, { timeout: 20_000 }, async t => {
    if (process.platform !== "darwin" && !(process.platform === "linux" && existsSync("/usr/bin/bwrap"))) {
      return t.skip("No native isolation tool on this test host");
    }
    const box = await fixture();
    t.after(() => box.close());
    // Bubblewrap gives the client fresh /tmp and TMPDIR mounts. Put the
    // stand-in outside both, like an installed CLI. HOME stays the empty fixture.
    const bin = mkdtempSync(join(process.platform === "linux" ? homedir() : box.root, ".agenc-test-bin-"));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    writeFileSync(join(bin, file), readFileSync(new URL("web-test-bot.cjs", import.meta.url)), { mode: 0o700 });
    symlinkSync(process.execPath, join(bin, "node"));
    const extra = agent === "codex" ? ["--model", "gpt-6.2-sol", "--effort", "max"] : [];
    const run = box.start(["--agent", agent, ...extra, "--ask", "Hi"], undefined, false, "pipe", bin);
    assert.equal(await run.ended, 0, run.errors());
    assert.equal(await run.line(), "Respuesta de prueba");
  });
}
