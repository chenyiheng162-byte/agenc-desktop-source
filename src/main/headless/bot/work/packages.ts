/**
 * The package sites for the closed room: a command that fetches packages or clones a public repository reaches the sites
 * on one short list, and nothing else.
 *
 * The room's own network has no way out. A small gate in the room listens on 127.0.0.1 and hands every connection through
 * a Unix socket to this side. This side takes `CONNECT host:443` for a name on the list, looks the name up itself, goes
 * to the address it checked, and passes on only a TLS connection that asks for that same name. It does not see what is
 * said there: the program in the room checks the site's certificate. No login, cookie or setting of this computer goes in.
 */
import { lookup as ask } from "node:dns/promises";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every name a command can reach. No setting and no command adds one. */
export const SITES: ReadonlySet<string> = new Set([
  "registry.npmjs.org", "registry.yarnpkg.com", "repo.yarnpkg.com",
  // A Grok computer has Python without pip. The last one gives pip itself.
  "pypi.org", "files.pythonhosted.org", "bootstrap.pypa.io",
  "github.com", "codeload.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "raw.githubusercontent.com", "gitlab.com",
  "crates.io", "index.crates.io", "static.crates.io",
  "proxy.golang.org", "sum.golang.org", "rubygems.org", "index.rubygems.org", "nodejs.org",
]);
const SITES_SAID = "npm, yarn, PyPI, GitHub, GitLab, crates.io, Go modules, RubyGems and nodejs.org";

/** For one command: connections at the same time, connections in all (some programs take one for each package), bytes in both directions. */
const MOST = { atOnce: 128, total: 20_000, bytes: 4 * 1024 ** 3 };
const SPENT = "This command used up what one command may fetch.";
const WAIT_MS = 15_000;

const list = (rows: string): BlockList => {
  const addresses = new BlockList();
  for (const row of rows.split(" ")) { const [base = "", bits] = row.split("/"); addresses.addSubnet(base, Number(bits), isIP(base) === 6 ? "ipv6" : "ipv4"); }
  return addresses;
};
/** Networks of somebody's own. */
const INNER = list("10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 198.18.0.0/15");
/** One of them belongs to no computer. A network with a way out of its own answers with it for the names it carries: the one of a Grok computer does so for GitHub and PyPI, and gives npm its true address. */
const STANDS_FOR = list("198.18.0.0/15");
/** This computer, its link, and what names no single computer. */
const SPECIAL = list("0.0.0.0/8 127.0.0.0/8 169.254.0.0/16 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 "
  + "2001::/23 2001:db8::/32 2002::/16 3fff::/20");
/** All that IPv6 gives out. Outside of it are this computer, its networks, and most IPv4 addresses in another form. */
const GIVEN = list("2000::/3");

/** An address of a network of somebody's own. Never this computer, its link or a metadata address. */
export const isInner = (address: string): boolean => isIP(address) === 6 ? /^f[cd][0-9a-f]{2}:/i.test(address) : isIP(address) === 4 && INNER.check(address, "ipv4");
/** An address of the open internet. */
export function isPublic(address: string): boolean {
  if (isIP(address) === 6) return GIVEN.check(address, "ipv6") && !SPECIAL.check(address, "ipv6");
  return isIP(address) === 4 && !SPECIAL.check(address, "ipv4") && !INNER.check(address, "ipv4");
}

/** The name a TLS connection asks for in its first words. Null when it names none or hides it, undefined while more has to come. */
export function nameIn(bytes: Buffer): string | null | undefined {
  if (bytes.length < 5) return undefined;
  const end = 5 + bytes.readUInt16BE(3);
  if (bytes[0] !== 22 || end > 5 + 16_384) return null;
  if (bytes.length < end) return undefined;
  const hello = bytes.subarray(5, end);
  let name: string | null = null;
  try {
    // A greeting (1) that is whole: its version, 32 random bytes, a session, the ciphers and the compressions, then the extensions.
    if (hello.readUInt8(0) !== 1 || hello.readUIntBE(1, 3) !== hello.length - 4) return null;
    let at = 38;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    for (at += 2; at < hello.length;) {
      const kind = hello.readUInt16BE(at), size = hello.readUInt16BE(at + 2);
      // The true name can be hidden in 0xfe0d.
      if (kind === 0xfe0d || (kind === 0 && name !== null)) return null;
      if (kind === 0) {
        // One name, and nothing beside it.
        if (hello.readUInt16BE(at + 4) !== size - 2 || hello.readUInt8(at + 6) !== 0 || hello.readUInt16BE(at + 7) !== size - 5) return null;
        name = hello.toString("latin1", at + 9, at + 4 + size);
      }
      at += 4 + size;
    }
  } catch { return null; }
  return name;
}

/** The first words of a program, once they are whole and ask for `host`. Null when it says anything else. */
const greeting = (near: Socket, head: Buffer, host: string): Promise<Buffer | null> => new Promise(resolve => {
  let bytes = head;
  const end = (words: Buffer | null) => { clearTimeout(timer); near.off("data", take).off("close", gone).pause(); resolve(words); };
  const look = () => { const name = nameIn(bytes); if (name !== undefined) end(name?.toLowerCase() === host ? bytes : null); };
  const take = (part: Buffer) => { bytes = Buffer.concat([bytes, part]); look(); }, gone = () => end(null);
  const timer = setTimeout(gone, WAIT_MS);
  near.on("data", take).on("close", gone);
  look();
});

/** Null when nobody answers there. */
const answered = (far: Socket): Promise<Socket | null> => new Promise(resolve => {
  far.setTimeout(WAIT_MS, () => far.destroy());
  far.on("error", () => { /* The end says it. */ }).once("close", () => resolve(null)).once("connect", () => { far.setTimeout(0); resolve(far); });
});

/** The gate in the room: every connection to `port` goes through the socket, then the command runs. It ends as the command does. */
const GATE = `const { connect, createServer } = require("node:net"), { signals } = require("node:os").constants;
const [socket, port, command, ...args] = process.argv.slice(1);
createServer({ allowHalfOpen: true }, near => {
  const far = connect({ path: socket, allowHalfOpen: true });
  for (const [from, to] of [[near, far], [far, near]]) from.on("error", () => to.destroy()).pipe(to);
}).listen(Number(port), "127.0.0.1", () => {
  require("node:child_process").spawn(command, args, { stdio: "inherit" })
    .on("error", error => { console.error(command + ": " + (error.code === "ENOENT" ? "not found" : error.message)); process.exit(127); })
    .on("exit", (code, signal) => process.exit(code ?? 128 + signals[signal]));
});`;

const IN_ROOM = { node: "/run/agenc/node", socket: "/run/agenc/gate.sock", port: "3128" };
/** Grok keeps this list up to date on its computer. It can name Grok's own way out, so every program uses it. */
const CERTIFICATES = "/etc/ssl/certs/ca-certificates.crt";
const way = `http://127.0.0.1:${IN_ROOM.port}`, here = "localhost,127.0.0.1,::1";
/** How each program finds the gate. */
const VARIABLES = {
  https_proxy: way, HTTPS_PROXY: way, no_proxy: here, NO_PROXY: here, NODE_USE_ENV_PROXY: "1",
  npm_config_https_proxy: way, npm_config_noproxy: here, YARN_HTTPS_PROXY: way, CARGO_HTTP_PROXY: way,
  // Nobody is there to type a login.
  GIT_TERMINAL_PROMPT: "0",
};
const FOR_CERTIFICATES = ["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "PIP_CERT", "GIT_SSL_CAINFO", "CARGO_HTTP_CAINFO", "CURL_CA_BUNDLE"];

/** Tests only: a far side of their own. The product sets nothing of this, and the check of the addresses is the same for both. */
export interface GateOptions {
  lookup?(host: string): Promise<readonly { address: string }[]>;
  /** Goes to an address that was checked. */
  call?(address: string): Socket;
  most?: Partial<typeof MOST>;
}

export interface Gate {
  /** What the room shows of it, as arguments of bubblewrap. */
  readonly mounts: readonly string[];
  readonly variables: Readonly<Record<string, string>>;
  /** The command, with the gate before it. */
  behind(command: readonly string[]): string[];
  /** For whoever reads why a command failed: a site it asked for and did not get. */
  advice(): string | undefined;
  close(): void;
}

/** Opens this side of the gate, for one command. */
export async function openGate({ lookup = host => ask(host, { all: true }), call = host => connect({ host, port: 443 }), most }: GateOptions = {}): Promise<Gate> {
  const { atOnce, total, bytes } = { ...MOST, ...most };
  const folder = mkdtempSync(join(tmpdir(), "agenc-gate-")), socket = join(folder, "s");
  const sockets = new Set<Socket>(), refused = new Set<string>(), silent = new Set<string>();
  let count = 0, passed = 0, closed = false;
  const keep = (one: Socket) => { sockets.add(one); one.once("close", () => sockets.delete(one)); if (closed) one.destroy(); };
  const cut = () => { for (const one of sockets) one.destroy(); };

  const answers = (host: string) => lookup(host).catch(() => []);
  let behindOne: Promise<boolean> | undefined;
  /** Some networks give every name an inner address, because they have one way out. Anywhere else such an answer is refused. */
  const oneWayOut = () => behindOne ??= Promise.all(["registry.npmjs.org", "pypi.org", "github.com"].map(answers))
    .then(all => all.every(rows => rows.length > 0 && rows.every(({ address }) => isInner(address))));
  const reach = async (host: string): Promise<Socket | null> => {
    const rows = await answers(host);
    // One address that does not fit is enough: the whole answer is not to be trusted.
    if (!rows.every(({ address }) => isPublic(address) || (isIP(address) === 4 && STANDS_FOR.check(address, "ipv4"))) && !(rows.every(({ address }) => isInner(address)) && await oneWayOut())) return null;
    for (const { address } of rows) { const far = closed ? null : await answered(call(address)); if (far) return far; }
    return null;
  };

  const server = createServer((_request, response) => { response.statusCode = 403; response.setHeader("connection", "close").end("Only https to the package sites goes through here.\n"); });
  server.on("connection", keep);
  server.on("connect", (request, _duplex, head) => {
    const near = request.socket, no = (status: string, words: string) => { near.end(`HTTP/1.1 ${status}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${words}\n`); };
    near.on("error", () => near.destroy());
    void (async () => {
      const asked = request.url?.toLowerCase() ?? "", host = asked.replace(/:443$/, "");
      if (!SITES.has(host) || host === asked) {
        // Only what can be a name is said again.
        if (refused.size < 3) refused.add(/^[\w.-]{1,100}(?::\d{1,5})?$/.test(host) ? host : "another address");
        return no("403 Forbidden", "This is not one of the package sites.");
      }
      if (++count > total || passed > bytes) return no("503 Service Unavailable", SPENT);
      const far = await reach(host);
      if (!far) { silent.add(host); return no("502 Bad Gateway", `${host} could not be reached.`); }
      keep(far);
      near.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const hello = await greeting(near, head, host);
      if (!hello) { near.destroy(); far.destroy(); return; }
      far.write(hello);
      for (const [from, to] of [[near, far], [far, near]] as const) {
        from.on("error", () => to.destroy()).on("data", part => { passed += part.length; if (passed > bytes) cut(); });
        from.pipe(to);
      }
    })().catch(() => near.destroy());
  });
  server.maxConnections = atOnce;
  const close = () => { closed = true; server.close(); cut(); rmSync(folder, { recursive: true, force: true }); };
  try { await new Promise<void>((resolve, reject) => { server.once("error", reject).listen(socket, resolve); }); } catch (error) { close(); throw error; }

  // A program of the system is there already. Any other is shown alone, without the folders around it.
  const system = process.execPath.startsWith("/usr/"), certificates = existsSync(CERTIFICATES);
  return {
    mounts: ["--ro-bind", socket, IN_ROOM.socket, ...(system ? [] : ["--ro-bind", process.execPath, IN_ROOM.node]), ...(certificates ? ["--ro-bind", CERTIFICATES, CERTIFICATES] : [])],
    variables: { ...VARIABLES, ...(certificates && Object.fromEntries(FOR_CERTIFICATES.map(name => [name, CERTIFICATES]))) },
    behind: command => [system ? process.execPath : IN_ROOM.node, "-e", GATE, "--", IN_ROOM.socket, IN_ROOM.port, ...command],
    advice: () => count > total || passed > bytes ? SPENT : refused.size > 0 ? `With packages a command reaches only ${SITES_SAID}. This one asked for ${[...refused].join(", ")}.`
      : silent.size > 0 ? `${[...silent][0]} could not be reached. Try again in a minute.` : undefined,
    close,
  };
}
