import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { parseCall, type PageEvent } from "../../shared/web.js";
import { Access, requestOrigin } from "./access.js";
import { BotSession, type BotRoute } from "./botSession.js";
import { Core, type Launch } from "./core.js";
import { providerSecrets } from "./machine.js";
import { market, projectFiles } from "./reads.js";

const TYPES = new Map(Object.entries({
  ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2",
  ".woff": "font/woff", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
}));
const LIMIT = 256 * 1024;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; " +
  "font-src 'self' data:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

function reject(res: ServerResponse, status: number) {
  res.writeHead(status, { Connection: "close" }).end();
}

async function body(req: IncomingMessage, res: ServerResponse) {
  if (Number(req.headers["content-length"]) > LIMIT) return reject(res, 413);
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > LIMIT) return reject(res, 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) as unknown; }
  catch { return reject(res, 400); }
}

export function webServer(page: string, hosts: string[], launch: Launch | (Pick<Launch, "folder" | "env"> & { bot: BotRoute })) {
  const access = new Access();
  let active: ServerResponse | undefined;
  let closing = false;
  const secrets = providerSecrets(launch.env);
  const containsSecret = (value: unknown) => {
    const encoded = JSON.stringify(value);
    return !!encoded && secrets.some(key => encoded.includes(JSON.stringify(key).slice(1, -1)));
  };
  // Keep opaque handles and protocol discriminators intact unless they match a key exactly.
  const protocol = new Set(["kind", "type", "lease", "pendingId", "id", "turnId", "clientMessageId",
    "operationId", "provider", "model", "sessionId", "core", "status"]);
  // Neither raw protocol frames nor diagnostics are returned. Remove credentials
  // even when a provider echoes one in a message, title or tool result.
  function serialize(data: unknown) {
    return JSON.stringify(data, (_key, value: unknown) => {
      if (/^__agenc(?:Session(?:AllowedRoots|Id|PlanFile)|BoundTargets)Sig$/.test(_key)) return undefined;
      if (typeof value !== "string" || (protocol.has(_key) && !secrets.includes(value))) return value;
      let text = value;
      for (const secret of secrets) if (text.includes(secret)) text = text.replaceAll(secret, "[hidden]");
      return text;
    });
  }
  // Only consecutive deltas of the same block can complete a key.
  let tail: { channel: string; prefix: string; event: PageEvent } | undefined;
  // Core can emit a single frame larger than the slow-reader budget.
  // Node counts that whole write until its callback, even while the browser
  // is reading. Allow one such frame per response and bound the queue behind it.
  const backlog = 4 * 1024 * 1024;
  const inFlight = new WeakMap<ServerResponse, number>();
  function write(event: PageEvent) {
    const res = active;
    if (!res || res.destroyed) return;
    const line = serialize(event) + "\n";
    const bytes = Buffer.byteLength(line);
    const large = inFlight.get(res) ?? 0;
    const pending = Math.max(0, res.writableLength - large);
    if (pending > backlog || (large && pending + bytes > backlog)) return void res.destroy();
    if (bytes > backlog) {
      inFlight.set(res, bytes);
      res.write(line, () => { inFlight.delete(res); });
    } else {
      res.write(line);
    }
  }
  function flush() {
    if (tail) write(tail.event);
    tail = undefined;
  }
  function emit(event: PageEvent) {
    if (!active || active.destroyed) return;
    if (event.kind === "connected" || event.kind === "submitted") tail = undefined;
    if (event.kind === "event" && "delta" in event.event && typeof event.event.delta === "string" && secrets.length) {
      const part = event.event;
      const channel = part.type === "reasoning" ? "reasoning:" + part.index :
        part.type === "plan_update" ? "plan:" + part.planItemId : part.type;
      if (tail && tail.channel !== channel) flush();
      let text = (tail?.prefix ?? "") + part.delta;
      tail = undefined;
      for (const key of secrets) text = text.replaceAll(key, "[hidden]");
      let end = text.length;
      for (const key of secrets) {
        let start = text.indexOf(key[0], Math.max(0, text.length - key.length + 1));
        while (start >= 0 && start < end) {
          if (key.startsWith(text.slice(start))) { end = start; break; }
          start = text.indexOf(key[0], start + 1);
        }
      }
      if (end < text.length) {
        const prefix = text.slice(end);
        // The transcript already saw the source event's ID and sequence.
        const continuation = { ...part, eventId: undefined, sequence: undefined, delta: prefix };
        tail = { channel, prefix, event: { kind: "event", event: continuation } };
      }
      event = { kind: "event", event: { ...part, delta: text.slice(0, end) } };
    } else if (event.kind === "event") {
      // Usage and status updates leave a block open.
      if (["message_committed", "tool_call", "tool_result", "reasoning", "plan_update"].includes(event.event.type)) flush();
    } else if (event.kind !== "core" || event.status === "stopped") {
      flush();
    }
    write(event);
  }
  const core = "bot" in launch ? new BotSession(launch.bot, launch.folder, emit, containsSecret) : new Core(launch, emit, containsSecret);
  let feed: Promise<unknown> | undefined;
  function stream(res: ServerResponse, lease: string) {
    active = res;
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
    emit({ kind: "connected", lease });
    const timer = setInterval(() => {
      if (res.writableLength > 65536) res.destroy();
      else res.write("\n");
    }, 15_000);
    res.once("close", () => {
      clearInterval(timer);
      if (access.disconnect(lease)) {
        active = undefined;
        core.disconnect();
      }
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    const post = req.method === "POST";
    const origin = requestOrigin(req.headers.host ?? "", req.headers.origin, post, req.socket.localPort!, hosts);
    if (!origin || req.headersDistinct.host?.length !== 1 || (req.headersDistinct.origin?.length ?? 0) > 1 ||
        (post && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
      res.writeHead(403, { Connection: "close", "Content-Type": "text/plain; charset=utf-8" })
        .end("This address is not allowed. Start AgenC again with --allow-host and its name.\n");
      return;
    }
    const path = req.url ?? "";
    if (req.method === "GET") {
      const file = path === "/" ? "index.html" : path.slice(1);
      const type = TYPES.get(extname(file));
      if (!type || (path !== "/" && !/^\/assets\/[\w-]+(?:\.[\w-]+)*\.[a-z0-9]+$/.test(path))) return reject(res, 404);
      const contents = await readFile(join(page, file)).catch(() => null);
      if (!contents) return reject(res, 404);
      res.writeHead(200, { "Content-Type": type }).end(contents);
      return;
    }
    if (!post || !/^\/api\/[a-z]+$/.test(path)) return reject(res, 404);
    if (req.headers["content-type"] !== "application/json") return reject(res, 415);
    const value = await body(req, res);
    if (res.writableEnded || res.destroyed || closing) return;
    const call = parseCall(path.slice(5), value);
    if (!call) return reject(res, 400);
    res.setHeader("Content-Type", "application/json");
    if (call.name === "pair") {
      const pair = access.pair(call.input.code, origin);
      if (!pair) return reject(res, 403);
      res.setHeader("Set-Cookie", pair.cookie);
      res.end(JSON.stringify({ proof: pair.proof }));
      return;
    }
    // Authorize after reading the last byte. A slow POST cannot retain a
    // grant across a reconnect, even with its former cookie and stream id.
    const identity = access.authorize(origin, req.headers.cookie, String(req.headers["x-agenc-proof"] ?? ""));
    if (!identity) return reject(res, 403);
    if (call.name === "connect") {
      const lease = access.connect(identity, call.input.takeover, () => {
        emit({ kind: "replaced" });
        active?.end();
        active = undefined;
        core.disconnect();
      });
      if (!lease) return reject(res, 409);
      return stream(res, lease);
    }
    const lease = String(req.headers["x-agenc-page"] ?? "");
    if (!access.owns(identity, lease)) return reject(res, 403);
    if ((call.name === "send" && containsSecret(call.input.text)) ||
        (call.name === "decide" && containsSecret(call.input.answers))) return reject(res, 400);
    const result = call.name === "files" ? ("bot" in launch || launch.folderProblem ? [] : await projectFiles(launch.folder, call.input.query))
      : call.name === "jobs" ? await (feed ??= market().finally(() => { feed = undefined; }))
      : await core.call(call);
    if (!access.owns(identity, lease)) return reject(res, 403);
    res.end(serialize(result));
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) reject(res, 409);
      else res.destroy();
    });
  });
  server.maxConnections = 32;
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("connect", (_req, socket) => socket.destroy());
  return {
    server, issue: () => access.issue(), start: () => core.start(),
    async close() {
      closing = true;
      active?.end();
      active = undefined;
      server.close();
      server.closeAllConnections();
      await core.close();
    },
  };
}
