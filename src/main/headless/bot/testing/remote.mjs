// One small call protocol between the local test chain and the programs that use it: length-prefixed v8 frames over a
// private Unix socket. Structured clones keep bigint, bytes, Map and undefined. Tests only, nothing here ships.
import { connect, createServer } from "node:net";
import { deserialize, serialize } from "node:v8";

const isSigner = value => typeof value.signTransactions === "function" || typeof value.signMessages === "function" ||
  typeof value.modifyAndSignTransactions === "function" || typeof value.modifyAndSignMessages === "function" ||
  typeof value.signAndSendTransactions === "function" || "keyPair" in value;

/** Plain data of anything the wallet passes around. A signer becomes its address, a callback or a signal is left out. */
export function pack(value, depth = 0) {
  if (depth > 60) throw new Error("Too deep for a test call.");
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value === null || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  if (value instanceof Date) return value;
  if (value instanceof AbortSignal) return undefined;
  if (value instanceof Error) return { $error: packError(value, depth) };
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [pack(k, depth + 1), pack(v, depth + 1)]));
  if (value instanceof Set) return new Set([...value].map(v => pack(v, depth + 1)));
  if (Array.isArray(value)) return value.map(v => pack(v, depth + 1));
  if (value instanceof URL) return String(value);
  if (isSigner(value)) return { address: value.address };
  const out = {};
  for (const key of Object.keys(value)) {
    const part = value[key];
    if (typeof part !== "function") out[key] = pack(part, depth + 1);
  }
  return out;
}

function packError(error, depth) {
  const props = {};
  for (const key of Object.keys(error)) if (!["cause", "message", "name", "stack"].includes(key) && typeof error[key] !== "function")
    props[key] = pack(error[key], depth + 1);
  return { type: error.constructor?.name ?? "Error", name: error.name, message: error.message, stack: error.stack, props,
    ...(error.cause !== undefined && { cause: pack(error.cause, depth + 1) }) };
}

/** `classes` rebuilds errors the wallet tells apart by class: { WalletError: (message, props, cause) => Error }. */
export function unpack(value, classes = {}) {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof Date) return value;
  if (value.$error) {
    const { type, name, message, stack, props, cause } = value.$error;
    const inner = cause === undefined ? undefined : unpack(cause, classes);
    const plain = unpack(props, classes);
    const error = classes[type]?.(message, plain, inner) ??
      Object.assign(new Error(message, inner === undefined ? undefined : { cause: inner }), plain);
    if (!classes[type]) Object.defineProperty(error, "name", { value: name, configurable: true, writable: true });
    error.stack = stack;
    return error;
  }
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [unpack(k, classes), unpack(v, classes)]));
  if (value instanceof Set) return new Set([...value].map(v => unpack(v, classes)));
  if (Array.isArray(value)) return value.map(v => unpack(v, classes));
  for (const key of Object.keys(value)) value[key] = unpack(value[key], classes);
  return value;
}

function frames(onFrame) {
  let rest = Buffer.alloc(0);
  return part => {
    rest = rest.length ? Buffer.concat([rest, part]) : part;
    while (rest.length >= 4) {
      const size = rest.readUInt32LE(0);
      if (rest.length < 4 + size) return;
      const body = rest.subarray(4, 4 + size);
      rest = rest.subarray(4 + size);
      onFrame(deserialize(Buffer.from(body)));
    }
  };
}
function send(socket, value) {
  if (socket.destroyed) return;
  const body = serialize(value);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  socket.write(Buffer.concat([head, body]));
}

/** `handle(who, target, method, args, flags)` answers one call. `who` is the name the client gave. */
export function serveRemote(socketPath, handle) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    let who = "?";
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    socket.on("data", frames(async message => {
      if (message.hello !== undefined) { who = message.hello; return; }
      const { id, target, method, args, flags } = message;
      let reply;
      try { reply = { id, ok: true, value: pack(await handle(who, target, method, args, flags ?? {})) }; }
      catch (error) { reply = { id, ok: false, error: pack(error instanceof Error ? error : new Error(String(error))) }; }
      send(socket, reply);
    }));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve({ close() { for (const s of sockets) s.destroy(); server.close(); } }));
  });
}

export function connectRemote(socketPath, who, classes = {}) {
  const socket = connect(socketPath);
  const waiting = new Map();
  let next = 0;
  let ended = null;
  const end = reason => {
    if (ended) return;
    ended = reason;
    for (const { reject } of waiting.values()) reject(new Error("fetch failed", { cause: Object.assign(new Error(reason), { code: "ECONNRESET" }) }));
    waiting.clear();
  };
  socket.on("error", error => end(error.message));
  socket.on("close", () => end("the local test chain ended"));
  socket.on("data", frames(message => {
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (!waiting.size) socket.unref();
    if (!call) return;
    if (message.ok) call.resolve(unpack(message.value, classes));
    else call.reject(unpack(message.error, classes));
  }));
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      send(socket, { hello: who });
      socket.unref();
      resolve({
        call(target, method, args = [], flags) {
          if (ended) return Promise.reject(new Error("fetch failed", { cause: Object.assign(new Error(ended), { code: "ECONNREFUSED" }) }));
          const id = ++next;
          socket.ref();
          return new Promise((done, fail) => {
            waiting.set(id, { resolve: done, reject: fail });
            send(socket, { id, target, method, args: pack(args), ...(flags && { flags }) });
          });
        },
        close: () => socket.destroy(),
      });
    });
  });
}
