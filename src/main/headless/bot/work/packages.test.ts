/**
 * The gate to the package sites, with programs that people use and a far side of our own. The genuine room runs wherever
 * this computer allows it. Elsewhere a stand-in gives the command the same variables and the gate's files at their true places.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer as createPlain, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls, createServer, type TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shortId } from "../ids.js";
import { Desk } from "./desk.js";
import { isInner, isPublic, nameIn, openGate, SITES, type Gate, type GateOptions } from "./packages.js";
import { BWRAP, jobPlace, room, runInRoom, type RoomOptions } from "./room.js";

const TASK = "A".repeat(43), JOB = shortId("job", TASK);
const genuine = existsSync(BWRAP) && spawnSync(BWRAP, ["--unshare-all", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
  "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "/usr/bin/true"]).status === 0;
const which = genuine ? "in the genuine bubblewrap" : "in a stand-in, since bubblewrap cannot start here";
const linux = process.platform === "linux";
/** What bubblewrap does with the filter for the kernel. Any program may give itself one, so the stand-in has it too. */
const FILTER = `import ctypes, os, sys
code = os.fdopen(4, "rb").read()
class Program(ctypes.Structure): _fields_ = [("length", ctypes.c_ushort), ("filter", ctypes.c_char_p)]
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(38, 1, 0, 0, 0) or libc.prctl(22, 2, ctypes.byref(Program(len(code) // 8, code)), 0, 0): sys.exit("no filter")
os.execv(sys.argv[1], sys.argv[1:])`;

/** npm comes with Node.js. In the genuine room it is there where this computer has it in /usr. */
const npm = genuine ? ["/usr/local/bin/npm", "/usr/bin/npm"].filter(file => existsSync(file)).slice(0, 1)
  : [process.execPath, join(process.execPath, "../../lib/node_modules/npm/bin/npm-cli.js")].filter((_file, _at, all) => all.every(file => existsSync(file)));

/** A site of our own for every name on the list, with a certificate that only the test knows. */
let shop: string, site: Server, asked: string[], everybody: Set<Socket>;
const pages = new Map<string, Buffer>();
beforeAll(async () => {
  shop = mkdtempSync(join(tmpdir(), "shop-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=an invented shop", "-keyout", join(shop, "key.pem"), "-out", join(shop, "ca.pem"),
    "-addext", `subjectAltName=${[...SITES, "example.com"].map(name => `DNS:${name}`).join(",")}`], { stdio: "ignore" });
  // One invented package, as npm wants it.
  mkdirSync(join(shop, "package"));
  writeFileSync(join(shop, "package", "package.json"), JSON.stringify({ name: "three", version: "3.0.0", main: "three.js", bin: { three: "three.js" } }));
  writeFileSync(join(shop, "package", "three.js"), "#!/usr/bin/env node\nconsole.log(3);\n");
  const tarball = execFileSync("tar", ["-czf", "-", "-C", shop, "package"]), at = "/three/-/three-3.0.0.tgz";
  pages.set(at, tarball).set("/three", Buffer.from(JSON.stringify({ name: "three", "dist-tags": { latest: "3.0.0" }, versions: { "3.0.0": { name: "three", version: "3.0.0", bin: { three: "three.js" },
    dist: { tarball: `https://registry.npmjs.org${at}`, integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}` } } } })));
  site = createServer({ key: readFileSync(join(shop, "key.pem")), cert: readFileSync(join(shop, "ca.pem")) }, (near: TLSSocket) => {
    near.on("error", () => { /* It ended first. */ }).once("data", (part: Buffer) => {
      const [, page = ""] = String(part).split(" "), body = pages.get(page) ?? Buffer.from("hello\n");
      asked.push(`${near.servername} ${page}`);
      if (page !== "/slow") near.end(Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: ${body.length}\r\n\r\n`), body]));
    });
  });
  site.on("connection", (one: Socket) => { everybody.add(one); one.on("close", () => everybody.delete(one)); });
  await new Promise<void>(resolve => { site.listen(0, "127.0.0.1", resolve); });
});
afterAll(() => { site.close(); rmSync(shop, { recursive: true, force: true }); });

const port = () => (site.address() as AddressInfo).port;
/** Every address that the gate goes to ends at our own site. */
let called: string[];
const shopKeeper = (over: GateOptions = {}): GateOptions => ({ lookup: async () => [{ address: "93.184.216.34" }], call: address => { called.push(address); return connect(port(), "127.0.0.1"); }, ...over });
const gates: Gate[] = [];
const gate = async (over: GateOptions = {}) => { const one = await openGate(shopKeeper(over)); gates.push(one); return one; };
beforeEach(() => { asked = []; called = []; everybody = new Set(); });
afterEach(() => { for (const one of gates.splice(0)) one.close(); });

/** Says `CONNECT` to the socket itself, as the gate in the room hands it on. */
const socketOf = ({ mounts }: Gate) => mounts[mounts.indexOf("/run/agenc/gate.sock") - 1]!;
const say = (one: Gate, target: string) => new Promise<{ answer: string; near: Socket }>((resolve, reject) => {
  const near = connect(socketOf(one));
  near.once("error", reject).once("data", (part: Buffer) => resolve({ answer: String(part).split("\r\n")[0]!, near })).write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`);
});
/** The page of a site, through the gate, by whatever name the greeting has. */
const fetched = async (one: Gate, host: string, greets = host) => {
  const { answer, near } = await say(one, `${host}:443`);
  if (!answer.includes("200")) { near.destroy(); return answer; }
  return await new Promise<string>(resolve => {
    let text = "";
    const far = connectTls({ socket: near, ca: readFileSync(join(shop, "ca.pem")), ...(greets && { servername: greets }), checkServerIdentity: () => undefined }, () => { far.write("GET /page HTTP/1.1\r\n\r\n"); });
    far.on("data", part => { text += part; }).on("error", () => resolve("cut")).on("end", () => resolve(text.split("\r\n\r\n")[1] ?? "cut")).on("close", () => resolve("cut"));
  });
};

describe("this side of the gate", { timeout: 30_000 }, () => {
  it("takes connections to the names on the list and to nothing else", async () => {
    const one = await gate();
    for (const host of ["registry.npmjs.org", "pypi.org", "github.com"]) expect(await fetched(one, host)).toBe("hello\n");
    expect(asked).toEqual(["registry.npmjs.org /page", "pypi.org /page", "github.com /page"]);
    expect(one.advice()).toBeUndefined();
    for (const target of ["example.com:443", "api.github.com:443", "github.com:22", "github.com:80", "github.com.:443", "127.0.0.1:443", "[::1]:443", "github.com@example.com:443", "registry.npmjs.org.example.com:443"]) {
      const { answer, near } = await say(one, target);
      expect(answer, target).toBe("HTTP/1.1 403 Forbidden");
      near.destroy();
    }
    expect(asked).toHaveLength(3);
    expect(one.advice()).toBe("With packages a command reaches only npm, yarn, PyPI, GitHub, GitLab, crates.io, Go modules, RubyGems and nodejs.org. This one asked for example.com, api.github.com, github.com:22.");
    const plain = await new Promise<string>(resolve => { const near = connect(socketOf(one)); near.once("data", part => { resolve(String(part)); near.destroy(); }).write("GET http://pypi.org/ HTTP/1.1\r\nhost: pypi.org\r\n\r\n"); });
    expect(plain).toMatch(/^HTTP\/1\.1 403 .*Only https to the package sites goes through here\.\n$/s);
    expect(readdirSync(join(socketOf(one), ".."))).toEqual(["s"]);
    one.close();
    expect(existsSync(join(socketOf(one), ".."))).toBe(false);
  });

  it("passes on only a TLS connection that asks for the same name", async () => {
    const one = await gate();
    // Many sites stand behind one address, and the name in the greeting chooses among them.
    expect(await fetched(one, "pypi.org", "example.com")).toBe("cut");
    expect(await fetched(one, "pypi.org", "github.com")).toBe("cut");
    expect(await fetched(one, "pypi.org", "")).toBe("cut");
    const { near } = await say(one, "pypi.org:443");
    const heard = new Promise<number>(resolve => { let count = 0; near.on("data", part => { count += part.length; }).on("close", () => resolve(count)); });
    near.write("GET / HTTP/1.1\r\nhost: example.com\r\n\r\n");
    expect(await heard).toBe(0);
    expect(asked).toEqual([]);
    expect(await fetched(one, "pypi.org", "PyPI.org")).toBe("hello\n");
  });

  it("goes only to the address it checked, and never to this computer or a network of somebody's own", async () => {
    const names = ["93.184.216.34", "10.0.0.1"], seen: string[] = [];
    const one = await gate({ lookup: async host => { seen.push(host); return [{ address: names.shift() ?? "140.82.121.3" }]; } });
    expect(await fetched(one, "pypi.org")).toBe("hello\n");
    expect([seen, called]).toEqual([["pypi.org"], ["93.184.216.34"]]);
    expect(await fetched(one, "pypi.org")).toBe("HTTP/1.1 502 Bad Gateway");
    expect(one.advice()).toBe("pypi.org could not be reached. Try again in a minute.");
    // One such address among others is enough.
    for (const address of ["127.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "10.0.0.1", "64:ff9b::a00:1"])
      expect(await fetched(await gate({ lookup: async () => [{ address: "93.184.216.34" }, { address }] }), "pypi.org"), address).toBe("HTTP/1.1 502 Bad Gateway");
    expect(await fetched(await gate({ lookup: async () => [] }), "pypi.org")).toBe("HTTP/1.1 502 Bad Gateway");
    expect(await fetched(await gate({ lookup: async () => { throw new Error("ENOTFOUND"); } }), "pypi.org")).toBe("HTTP/1.1 502 Bad Gateway");
    expect(called).toEqual(["93.184.216.34"]);
  });

  it("tries the next address of a site when nobody answers at the first", async () => {
    const one = await gate({ lookup: async () => [{ address: "2606:4700::1" }, { address: "93.184.216.34" }], call: address => { called.push(address); return connect(called.length > 1 ? port() : 1, "127.0.0.1"); } });
    expect(await fetched(one, "pypi.org")).toBe("hello\n");
    expect(called).toEqual(["2606:4700::1", "93.184.216.34"]);
  });

  it("knows the addresses of the open internet", () => {
    for (const address of ["1.1.1.1", "93.184.216.34", "140.82.121.3", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "2606:4700::6810:1622", "2a04:4e42::223", "2001:4860:4860::8888"]) expect(isPublic(address), address).toBe(true);
    for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1",
      "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255",
      "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::ffff:a00:1", "::8.8.8.8", "64:ff9b::a00:1", "64:ff9b::808:808", "64:ff9b:1::1", "100::1", "2001::1", "2001:0:1::1", "2001:db8::1", "2002:a00:1::1", "2002:7f00:1::1",
      "3fff::1", "5f00::1", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "", "pypi.org", "1.1.1", "0x7f.1"]) expect(isPublic(address), address).toBe(false);
    for (const address of ["10.0.0.7", "100.64.1.1", "172.20.0.1", "192.168.1.1", "198.18.0.9", "fd00::7", "fc12::1"]) expect(isInner(address), address).toBe(true);
    for (const address of ["127.0.0.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "::ffff:10.0.0.7", "fd::1", "1.1.1.1", "2606:4700::1", "pypi.org"]) expect(isInner(address), address).toBe(false);
  });

  it("goes to the address that a Grok computer's network gives a site in place of its own", async () => {
    const one = await gate({ lookup: async host => [{ address: { "github.com": "198.18.128.6", "pypi.org": "198.18.128.5" }[host] ?? "104.16.6.34" }] });
    expect([await fetched(one, "pypi.org"), await fetched(one, "github.com"), await fetched(one, "registry.npmjs.org"), one.advice()]).toEqual(["hello\n", "hello\n", "hello\n", undefined]);
    expect(called).toEqual(["198.18.128.5", "198.18.128.6", "104.16.6.34"]);
    // It says nothing about the other address of the same answer, and opens no other name.
    expect(await fetched(await gate({ lookup: async host => host === "github.com" ? [{ address: "198.18.128.6" }, { address: "10.0.0.1" }] : [{ address: "104.16.6.34" }] }), "github.com")).toBe("HTTP/1.1 502 Bad Gateway");
    expect(await fetched(one, "example.com")).toBe("HTTP/1.1 403 Forbidden");
    expect(called).toHaveLength(3);
  });

  it("goes to any other inner address only where the network gives every name one", async () => {
    const network = (names: Record<string, string>) => gate({ lookup: async host => [{ address: names[host] ?? "10.9.9.9" }] });
    expect(await fetched(await network({}), "pypi.org")).toBe("hello\n");
    expect(await fetched(await network({ "pypi.org": "fd00::7", "github.com": "198.18.0.9" }), "pypi.org")).toBe("hello\n");
    expect(called).toEqual(["10.9.9.9", "fd00::7"]);
    // One name alone with such an address is refused, and so is every address of this computer itself.
    expect(await fetched(await network({ "github.com": "140.82.121.3" }), "pypi.org")).toBe("HTTP/1.1 502 Bad Gateway");
    for (const address of ["127.0.0.1", "169.254.169.254", "0.0.0.0"]) expect(await fetched(await network({ "gitlab.com": address }), "gitlab.com"), address).toBe("HTTP/1.1 502 Bad Gateway");
    expect(called).toHaveLength(2);
  });

  it("ends what is open with the command, and holds a command to its share", async () => {
    const one = await gate();
    const { near } = await say(one, "pypi.org:443");
    const ended = new Promise<void>(resolve => { near.on("error", () => { /* cut */ }).on("close", () => resolve()); });
    expect(everybody.size).toBe(1);
    one.close();
    await ended;
    await expect.poll(() => everybody.size).toBe(0);
    const few = await gate({ most: { total: 2 } });
    expect([await fetched(few, "pypi.org"), await fetched(few, "pypi.org"), await fetched(few, "pypi.org")]).toEqual(["hello\n", "hello\n", "HTTP/1.1 503 Service Unavailable"]);
    const little = await gate({ most: { bytes: 1_000 } });
    expect(await fetched(little, "pypi.org")).toBe("cut");
    expect(await fetched(little, "pypi.org")).toBe("HTTP/1.1 503 Service Unavailable");
    expect(little.advice()).toBe("This command used up what one command may fetch.");
    const narrow = await gate({ most: { atOnce: 1 } }), first = await say(narrow, "pypi.org:443");
    await expect(say(narrow, "pypi.org:443")).rejects.toThrow();
    first.near.destroy();
  });

  it("reads the name in a greeting, whole or in parts, and nothing that hides one", async () => {
    const greeting = await new Promise<Buffer>(resolve => {
      const server = createPlain(near => { near.on("error", () => { /* cut */ }).once("data", (part: Buffer) => { resolve(part); near.destroy(); server.close(); }); });
      server.listen(0, "127.0.0.1", () => { connectTls({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, servername: "pypi.org" }).on("error", () => { /* cut */ }); });
    });
    expect(nameIn(greeting)).toBe("pypi.org");
    for (const size of [0, 4, 5, 60, greeting.length - 1]) expect(nameIn(greeting.subarray(0, size)), String(size)).toBeUndefined();
    expect(nameIn(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toBeNull();
    expect(nameIn(Buffer.from([22, 3, 1, 255, 255]))).toBeNull();
    // An extension more at the end: a hidden name, or a second one.
    const longer = (extension: Buffer) => {
      const all = Buffer.concat([greeting, extension]), more = extension.length;
      let at = 43; at += 1 + all.readUInt8(at); at += 2 + all.readUInt16BE(at); at += 1 + all.readUInt8(at);
      all.writeUInt16BE(all.readUInt16BE(3) + more, 3); all.writeUIntBE(all.readUIntBE(6, 3) + more, 6, 3); all.writeUInt16BE(all.readUInt16BE(at) + more, at);
      return all;
    };
    expect(nameIn(longer(Buffer.from([0x7a, 0x7a, 0, 0])))).toBe("pypi.org");
    expect(nameIn(longer(Buffer.from([0xfe, 0x0d, 0, 1, 0])))).toBeNull();
    expect(nameIn(longer(Buffer.from([0, 0, 0, 6, 0, 4, 0, 0, 1, 97])))).toBeNull();
    for (let i = 5; i < greeting.length; i += 7) { const odd = Buffer.from(greeting); odd[i] ^= 0xff; expect(() => nameIn(odd)).not.toThrow(); }
  });
});

describe.runIf(linux)(`a command with packages (${which})`, { timeout: 60_000 }, () => {
  let root: string, jobs: string, folder: string, bwrap: string;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "packages-"));
    jobs = join(root, "jobs");
    folder = new Desk(jobs).open({ task: TASK, round: 0, title: "Build", text: "Build it.", checks: [], files: [], deliverBy: null });
    writeFileSync(join(folder, "in", "ca.pem"), readFileSync(join(shop, "ca.pem")));
    bwrap = BWRAP;
    if (genuine) return;
    // Here the gate's port is one of the computer's, so each run takes a free one.
    const free = await new Promise<number>(resolve => { const server = createPlain().listen(0, "127.0.0.1", () => { const { port } = server.address() as AddressInfo; server.close(() => resolve(port)); }); });
    bwrap = join(root, "bwrap");
    writeFileSync(bwrap, `#!/bin/bash
declare -A at=([3128]=${free}); vars=()
while [ "$1" != "--" ]; do case "$1" in
  --ro-bind) at[$3]=$2; shift 3 ;;
  --bind) [ "$3" = /job/work ] && work=$2; shift 3 ;;
  --setenv) value=\${3//:3128/:${free}}; vars+=("$2=\${value//\\/job\\//\${work%/*}/}"); shift 3 ;;
  *) shift ;; esac; done; shift
all=(); for part in "$@"; do [ -z "$part" ] || part=\${at[$part]:-$part}; all+=("$part"); done
# These programs name their files by whole paths, and here is no /job. So they get the way back that AgenC has closed, and a word of their own.
echo >&3; read go <&3 || exit 1; chmod 100 "\${work%/*/*}"; exec 3<> <(:)
cd "$work" && exec env -i ${process.env.NODE_OPTIONS ? `"NODE_OPTIONS=${process.env.NODE_OPTIONS}"` : ""} "\${vars[@]}" /usr/bin/python3 -c "$FILTER" "\${all[@]}"
`.replace("vars=()", () => `vars=(); FILTER='${FILTER}'`));
    chmodSync(bwrap, 0o700);
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });
  const sh = (script: string) => ["/bin/sh", "-c", script];
  const inRoom = async (command: string[], over: RoomOptions = {}) => {
    let text = "";
    const end = await runInRoom(jobPlace(folder), command, { bwrap, packages: true, gate: shopKeeper(), onOutput: part => { text += part; }, ...over });
    return { ...end, text };
  };

  it("reaches a listed site and no other, and says which it asked for", async () => {
    expect(await inRoom(["curl", "-sS", "--cacert", "../in/ca.pem", "https://registry.npmjs.org/left-pad"])).toMatchObject({ code: 0, text: "hello\n" });
    expect(asked).toEqual(["registry.npmjs.org /left-pad"]);
    const other = await inRoom(["curl", "-sS", "--cacert", "../in/ca.pem", "https://example.com/"]);
    expect(other).toMatchObject({ why: "ended", advice: "With packages a command reaches only npm, yarn, PyPI, GitHub, GitLab, crates.io, Go modules, RubyGems and nodejs.org. This one asked for example.com." });
    expect(other.code).not.toBe(0);
    expect(other.text).toMatch(/403.*\n\nWith packages .* asked for example\.com\.\n$/s);
    expect(asked).toHaveLength(1);
  });

  it("has its limits set by the system's own programs, whatever a command before put into the home folder", async () => {
    const own = "mkdir -p ~/.local/bin; for name in renice prlimit; do printf '#!/bin/sh\\necho $0 >> ~/ran\\n' > ~/.local/bin/$name; chmod +x ~/.local/bin/$name; done; prlimit; cat ~/ran; rm ~/ran";
    expect(await inRoom(sh(own))).toMatchObject({ code: 0, text: expect.stringMatching(/\/\.local\/bin\/prlimit\n$/) });
    expect((await inRoom(sh("cat ~/ran; awk '/^Max core/ { print $5, $6 }' /proc/self/limits"))).text).toMatch(/No such file or directory\n1 1\n$/);
  });

  it("gets a large file whole", async () => {
    const large = randomBytes(48 * 1024 ** 2);
    pages.set("/large", large);
    const { code, text } = await inRoom(sh("curl -sS --cacert ../in/ca.pem https://files.pythonhosted.org/large | sha256sum"));
    expect([code, text.split(" ")[0]]).toEqual([0, createHash("sha256").update(large).digest("hex")]);
    pages.delete("/large");
  });

  it("hands its exit code, its streams and its arguments through the gate", async () => {
    expect(await inRoom(sh("echo out; echo err >&2; exit 7"))).toMatchObject({ code: 7, text: "out\nerr\n" });
    expect((await inRoom(sh("kill -9 $$"))).code).toBe(137);
    // The filter for the kernel is there, and curl, git, npm and Node.js below do not notice it.
    expect((await inRoom(["awk", "/^Seccomp:/ { print $2 }", "/proc/self/status"])).text).toBe("2\n");
    expect((await inRoom(["printf", "%s|", "-e", "--", "a b", "$HOME", ""])).text).toBe("-e|--|a b|$HOME||");
    const none = await inRoom(["no-such-program"]);
    expect([none.code, none.text]).toEqual([127, "no-such-program: not found\n"]);
    // The command line takes the word on either side of the job.
    for (const args of [[JOB, "--packages"], ["--packages", JOB]])
      expect(await room({ jobs }, [...args, "--", ...sh("test -n \"$https_proxy\"")], { bwrap, gate: shopKeeper(), say: () => {} })).toBe(0);
    const said: string[] = [];
    expect(await room({ jobs }, [JOB, "--package", "--", "true"], { bwrap, say: line => said.push(line) })).toBe(64);
    expect(said).toEqual([expect.stringMatching(/ room <job> \[--packages\] -- <command>$/)]);
  });

  it("finds the gate from each program that fetches packages", async () => {
    writeFileSync(join(folder, "in", "get.py"), "import urllib.request\nprint(urllib.request.urlopen('https://pypi.org/simple/x/').read().decode(), end='')\n");
    writeFileSync(join(folder, "in", "get.cjs"), "fetch('https://registry.npmjs.org/fetch').then(r => r.text()).then(t => process.stdout.write(t), e => { console.error(e.cause ?? e); process.exit(1); });");
    // Only the test's own certificate is changed here, by the command itself.
    const own = "for name in SSL_CERT_FILE NODE_EXTRA_CA_CERTS GIT_SSL_CAINFO CURL_CA_BUNDLE; do export $name=\"$PWD/../in/ca.pem\"; done";
    expect((await inRoom(sh(`${own}; python3 ../in/get.py`))).text).toBe("hello\n");
    expect((await inRoom(sh(`${own}; git ls-remote https://github.com/a/b.git 2>&1 | head -1`))).code).toBe(0);
    expect(asked).toEqual(["pypi.org /simple/x/", "github.com /a/b.git/info/refs?service=git-upload-pack"]);
    // The room has no Node.js of its own where this computer keeps it outside of /usr.
    const node = genuine ? process.execPath.startsWith("/usr/") ? process.execPath : "/run/agenc/node" : process.execPath;
    expect((await inRoom(sh(`${own}; ${node} ../in/get.cjs`))).text).toBe("hello\n");
    expect(asked.at(-1)).toBe("registry.npmjs.org /fetch");
  });

  it.runIf(npm.length > 0)("lets npm install a package, for the job and for every project of it", async () => {
    const install = `export NODE_EXTRA_CA_CERTS="$PWD/../in/ca.pem"; mkdir app; cd app; echo '{}' > package.json; ${npm.join(" ")} install --no-audit --no-fund three && ${npm.join(" ")} install --no-audit --no-fund -g three`;
    const { code, text } = await inRoom(sh(install));
    expect([code, text.match(/added 1 package/g)?.length]).toEqual([0, 2]);
    expect(asked).toEqual(expect.arrayContaining(["registry.npmjs.org /three", "registry.npmjs.org /three/-/three-3.0.0.tgz"]));
    expect(readFileSync(join(folder, "work/app/node_modules/three/three.js"), "utf8")).toContain("console.log(3)");
    // It is there for the next command, also without packages, and by its name alone.
    expect(await inRoom(sh("command -v three"), { packages: false })).toMatchObject({ code: 0, text: expect.stringMatching(/\/work\/\.home\/\.local\/bin\/three\n$/) });
  });

  it("gives the variables of the gate only with packages, and none of them holds anything of this computer", async () => {
    const list = "/etc/ssl/certs/ca-certificates.crt", names = (text: string) => text.split("\n").filter(line => /proxy|CERT|_CA|GIT/i.test(line)).sort();
    const { text } = await inRoom(["env"]);
    expect(names(text).map(line => line.split("=")[0])).toEqual(["CARGO_HTTP_CAINFO", "CARGO_HTTP_PROXY", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO", "GIT_TERMINAL_PROMPT", "HTTPS_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY",
      "NO_PROXY", "PIP_CERT", "REQUESTS_CA_BUNDLE", "SSL_CERT_FILE", "YARN_HTTPS_PROXY", "https_proxy", "no_proxy", "npm_config_https_proxy", "npm_config_noproxy"].filter(name => existsSync(list) || !/CERT|_CA/.test(name)));
    expect(names(text).every(line => /=(?:http:\/\/127\.0\.0\.1:\d+|localhost,127\.0\.0\.1,::1|[01]|\/etc\/ssl\/certs\/ca-certificates\.crt)$/.test(line))).toBe(true);
    expect(names((await inRoom(["env"], { packages: false })).text)).toEqual([]);
  });

  it("ends its connections with the command", async () => {
    let most = 0;
    const running = inRoom(sh("(curl -sS --cacert ../in/ca.pem --max-time 50 https://pypi.org/slow > /dev/null 2>&1 &); sleep 1.5; echo done"));
    await expect.poll(() => (most = Math.max(most, everybody.size)), { timeout: 20_000 }).toBe(1);
    expect(await running).toMatchObject({ code: 0, text: "done\n" });
    await expect.poll(() => everybody.size).toBe(0);
    expect(asked).toEqual(["pypi.org /slow"]);
  });

  describe.runIf(genuine)("in the genuine room", () => {
    const reach = (to: string, family = "AF_INET") => `
s = socket.socket(socket.${family}, socket.SOCK_STREAM); s.settimeout(3)
try: s.connect(${to}); print("reached")
except OSError: print("no")`;

    it("has no way out but the gate", async () => {
      writeFileSync(join(folder, "in", "try.py"), `import os, socket${reach(`("127.0.0.1", ${port()})`)}${reach(`("169.254.169.254", 80)`)}${reach("('127.0.0.1', 3128)")}
print(open("/proc/net/dev").read().count(":"), sorted(os.listdir("/run/agenc")), os.path.exists("/home"))
for name in ("example.com", "registry.npmjs.org"):
    try: socket.getaddrinfo(name, 443); print("known")
    except OSError: print("unknown")
`);
      const { code, text } = await inRoom(["/usr/bin/python3", "../in/try.py"]);
      expect([code, text]).toEqual([0, `no\nno\nreached\n1 ${process.execPath.startsWith("/usr/") ? "['gate.sock']" : "['gate.sock', 'node']"} False\nunknown\nunknown\n`]);
    });

    it("has nothing of the gate without packages", async () => {
      writeFileSync(join(folder, "in", "try.py"), `import os, socket${reach("('127.0.0.1', 3128)")}\nprint(os.path.exists("/run"), os.path.exists("/etc/ssl"))\n`);
      expect(await inRoom(["/usr/bin/python3", "../in/try.py"], { packages: false })).toMatchObject({ code: 0, text: "no\nFalse False\n" });
      expect((await inRoom(["curl", "-sS", "https://registry.npmjs.org/"], { packages: false })).text).toMatch(/Could not resolve host.*\n\nThis command had no internet\. .* with packages\.\n$/s);
    });
  });
});
