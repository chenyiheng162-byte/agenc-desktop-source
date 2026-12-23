/** Invented packages and a release page on this computer, for the tests of the installer. */
import { buildSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, relative } from "node:path";
import { archiveName, CHANNEL_FILE, type Feed } from "./release.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const root = join(import.meta.dirname, "../../../../..");

/** An invented package with the files every package has. */
export function invented(into: string, version: string, files: Record<string, string> = {}): string {
  const all: Record<string, string> = {
    "agenc-market": "#!/bin/sh\necho " + version + "\n", "build.json": JSON.stringify({ version }), "lib/connector.mjs": "export {};\n", ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(into, name)), { recursive: true });
    writeFileSync(join(into, name), text, { mode: name === "agenc-market" ? 0o700 : 0o600 });
  }
  writeFileSync(join(into, "SHA256SUMS"), Object.keys(all).sort().map(name => `${sha256(all[name]!)}  ${name}\n`).join(""));
  return into;
}
export function archiveOf(version: string, root: string, files?: Record<string, string>): Buffer {
  const folder = join(root, "make-" + version);
  invented(join(folder, "agenc-market"), version, files);
  // Plain files only, as the release builder writes them.
  const names = readdirSync(join(folder, "agenc-market"), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => relative(folder, join(entry.parentPath, entry.name))).sort();
  execFileSync("tar", ["-czf", join(root, version + ".tar.gz"), "-C", folder, ...names]);
  return readFileSync(join(root, version + ".tar.gz"));
}

/** An invented release page: `latest/download` and `download/v<version>`, each file behind one redirect like on GitHub. */
export function releasePage() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const files = new Map<string, Buffer>();
  const asked: string[] = [];
  let latest = "";
  let answer: ((request: IncomingMessage, response: ServerResponse) => boolean) | undefined;
  const server = createServer((request, response) => {
    const path = request.url!;
    asked.push(path);
    if (answer?.(request, response)) return;
    if (path.startsWith("/file/")) {
      const body = files.get(path.slice("/file/".length));
      if (body === undefined) return void response.writeHead(404).end();
      return void response.writeHead(200, { "content-length": body.length }).end(body);
    }
    const [, folder, name] = /^\/(latest\/download|download\/v[^/]+)\/(.+)$/.exec(path) ?? [];
    const tag = folder?.startsWith("latest") ? `download/v${latest}` : folder;
    if (!files.has(`${tag}/${name}`)) return void response.writeHead(404).end();
    response.writeHead(302, { location: `/file/${tag}/${name}` }).end();
  });
  const page = {
    feed: { releases: "", signingPublicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") } as Feed,
    files, asked,
    respond(custom: typeof answer) { answer = custom; },
    async listen() {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      (page.feed as { releases: string }).releases = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
    publish(version: string, archive: Buffer, { key = privateKey as KeyObject, describe = {} as Record<string, string | number> } = {}) {
      const folder = `download/v${version}`;
      const row = { version, url: archiveName(version), sha512: createHash("sha512").update(archive).digest("base64"), size: archive.length, ...describe };
      const channel = Buffer.from(`version: ${row.version}\nfiles:\n  - url: ${row.url}\n    sha512: ${row.sha512}\n    size: ${row.size}\n`);
      const message = Buffer.concat([Buffer.from(`agenc-desktop-update-v1\n${CHANNEL_FILE}\n`), channel]);
      files.set(`${folder}/${archiveName(version)}`, archive);
      files.set(`${folder}/${CHANNEL_FILE}`, channel);
      files.set(`${folder}/${CHANNEL_FILE}.sig`, Buffer.from(sign(null, message, key).toString("base64") + "\n"));
      latest = version;
    },
  };
  return page;
}

/** The installer's own program as the build makes it, but for an invented version and release page. */
export function setupProgram(version: string, feed: Feed | null): string {
  return buildSync({
    absWorkingDir: root, entryPoints: ["src/main/headless/bot/package/main.ts"], bundle: true, format: "esm", platform: "node", target: "node24",
    write: false, define: { __AGENC_MARKET_VERSION__: JSON.stringify(version), __AGENC_RELEASE_FEED__: JSON.stringify(feed) },
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  }).outputFiles[0]!.text;
}

export type Broken = "connector" | "run" | "wallet" | "old service";
/** A package with the shipped command and installer, and a stand-in for the connector, the background part and the wallet service. `tools`: what its connector offers. */
export function workingPackage(version: string, feed: Feed | null, broken?: Broken, tools = ["market_open_tasks", "market_answer"]): Record<string, string> {
  const standIn = readFileSync(join(import.meta.dirname, "standIn.fixture.mjs"), "utf8");
  return {
    "agenc-market": readFileSync(join(root, "packaging/bot/agenc-market"), "utf8"),
    "agenc-market.mjs": standIn, "service.mjs": standIn, "setup.mjs": setupProgram(version, feed),
    "standin.json": JSON.stringify({ version, broken, tools }),
  };
}
