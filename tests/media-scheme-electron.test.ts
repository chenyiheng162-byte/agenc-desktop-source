// The chat's media scheme in Electron, with the app's own handler, preload, window policy and the rule that keeps the page to its
// folder: the app's window shows a picture, a voice note, a video and a plugin's logo, and reads none of them; another page in the
// same session gets nothing.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** One second of silence, 8 bits at 8 kHz. */
function wav(): Buffer {
  const bytes = Buffer.alloc(44 + 8_000, 0x80);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(8_036, 4); bytes.write("WAVEfmt ", 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8_000, 24); bytes.writeUInt32LE(8_000, 28); bytes.writeUInt16LE(1, 32); bytes.writeUInt16LE(8, 34); bytes.write("data", 36); bytes.writeUInt32LE(8_000, 40);
  return bytes;
}

const MAIN = String.raw`
  const { app, BrowserWindow, protocol, session } = require("electron");
  const { join } = require("node:path"), { pathToFileURL } = require("node:url"), http = require("node:http");
  const { MEDIA_SCHEME, mediaHandler, MediaFiles, keepPageToItsFolder } = require("./media.cjs");
  app.setPath("userData", join(__dirname, "profile"));
  app.commandLine.appendSwitch("disable-gpu");
  protocol.registerSchemesAsPrivileged([MEDIA_SCHEME]);
  const key = "0123456789abcdef", chat = join(__dirname, "chat"), page = join(__dirname, "app", "index.html"), answers = [];
  const files = new MediaFiles(50);
  files.addChats([{ cwd: chat }]);
  app.whenReady().then(async () => {
    keepPageToItsFolder(session.defaultSession, pathToFileURL(page).href);
    const handler = mediaHandler(key, files, id => id === "abc" ? join(__dirname, "plugin", "logo.svg") : undefined);
    protocol.handle(MEDIA_SCHEME.scheme, async request => { const response = await handler(request); answers.push(response.status); return response; });
    const server = http.createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end("<!doctype html><body>another page"); });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const webPreferences = { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false };
    const own = new BrowserWindow({ show: false, webPreferences: { ...webPreferences, preload: join(__dirname, "app", "preload.cjs"), additionalArguments: ["--agenc-media-key=" + key] } });
    const other = new BrowserWindow({ show: false, webPreferences });
    await own.loadFile(page);
    await other.loadURL("http://127.0.0.1:" + server.address().port + "/");
    const probe = async (window, address) => {
      const run = source => window.webContents.executeJavaScript(source, true);
      const at = name => JSON.stringify(address(join(chat, name)));
      return {
        picture: await run("new Promise(done => { const i = new Image(); i.onload = () => done('shown'); i.onerror = () => done('nothing'); i.src = " + at("a b.png") + "; })"),
        sound: await run("new Promise(done => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => done('shown ' + a.duration); a.onerror = () => done('nothing'); a.src = " + at("note.wav") + "; })"),
        video: await run("new Promise(done => { const v = document.createElement('video'); v.preload = 'metadata'; v.onloadedmetadata = () => done('shown ' + v.videoWidth); v.onerror = () => done('nothing'); v.src = " + at("clip.mp4") + "; })"),
        outside: await run("new Promise(done => { const i = new Image(); i.onload = () => done('shown'); i.onerror = () => done('nothing'); i.src = " + JSON.stringify(address(join(__dirname, "private.png"))) + "; })"),
        direct: await run("new Promise(done => { const i = new Image(); i.onload = () => done('shown'); i.onerror = () => done('nothing'); i.src = " + JSON.stringify(pathToFileURL(join(chat, "a b.png")).href) + "; })"),
        fetched: await run("fetch(" + at("a b.png") + ").then(r => r.ok ? 'read' : 'refused').catch(() => 'closed')"),
        requested: await run("new Promise(done => { const x = new XMLHttpRequest(); x.onload = () => done(x.status === 200 || x.response.length > 40 ? 'read' : 'refused'); x.onerror = () => done('closed'); try { x.open('GET', " + at("a b.png") + "); x.send(); } catch { done('closed'); } })"),
      };
    };
    const keyed = await own.webContents.executeJavaScript("window.mediaSrc('/x.png')");
    const result = {
      keyed: keyed === "agenc-media://" + key + "/%2Fx.png",
      own: await probe(own, path => "agenc-media://" + key + "/" + encodeURIComponent(path)),
      other: await probe(other, path => "agenc-media://" + encodeURIComponent(path)),
      ranged: answers.includes(206),
      logo: await own.webContents.executeJavaScript("new Promise(done => { const i = new Image(); i.onload = () => done('shown ' + i.naturalWidth); i.onerror = () => done('nothing'); i.src = 'agenc-media://plugin-logo/abc'; })"),
    };
    process.stdout.write("MEDIA_SCHEME:" + JSON.stringify(result) + "\n");
    server.close();
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
`;

it("shows a chat's media in the app's own window only", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-media-scheme-"));
  try {
    for (const folder of ["app", "chat", "plugin"]) await mkdir(join(directory, folder));
    await writeFile(join(directory, "plugin", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24"/></svg>');
    await writeFile(join(directory, "chat", "a b.png"), png);
    await writeFile(join(directory, "private.png"), png);
    await writeFile(join(directory, "chat", "note.wav"), wav());
    await writeFile(join(directory, "chat", "clip.mp4"), await readFile(join(repo, "tests/fixtures/generated-media-clip.mp4")));
    // The window's own page, with its policy, and one small script in place of the app.
    const page = await readFile(join(repo, "src/renderer/index.html"), "utf8");
    expect(page).toContain("Content-Security-Policy");
    await writeFile(join(directory, "app", "index.html"), page.replace('type="module" src="/index.tsx"', 'src="page.js"'));
    const bundle = { bundle: true, logLevel: "silent" } as const;
    await build({ ...bundle, stdin: { contents: "export * from './src/main/mediaProtocol.ts'; export * from './src/main/mediaFiles.ts'; export * from './src/main/shellFiles.ts';", resolveDir: repo, loader: "ts" }, platform: "node", format: "cjs", outfile: join(directory, "media.cjs") });
    await build({ ...bundle, entryPoints: [join(repo, "src/preload/index.ts")], platform: "node", format: "cjs", external: ["electron"], outfile: join(directory, "app", "preload.cjs") });
    await build({ ...bundle, stdin: { contents: "import { mediaSrc } from './src/renderer/src/components/MediaImage.tsx'; window.mediaSrc = mediaSrc;", resolveDir: repo, loader: "ts" }, platform: "browser", format: "iife", outfile: join(directory, "app", "page.js") });
    await writeFile(join(directory, "main.cjs"), MAIN);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [join(directory, "main.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { errors += String(chunk); });
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("exit", done); });
    expect(code, errors).toBe(0);
    const result = JSON.parse(/^MEDIA_SCHEME:(.+)$/m.exec(output)![1]!) as Record<string, unknown>;
    expect(result).toEqual({
      keyed: true, ranged: true, logo: "shown 24",
      own: { picture: "shown", sound: "shown 1", video: "shown 160", outside: "nothing", direct: "nothing", fetched: "closed", requested: "closed" },
      other: { picture: "nothing", sound: "nothing", video: "nothing", outside: "nothing", direct: "nothing", fetched: expect.stringMatching(/closed|refused/), requested: expect.stringMatching(/closed|refused/) },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
