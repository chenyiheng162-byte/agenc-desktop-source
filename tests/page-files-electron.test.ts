// The window's page and the files on the computer, in Electron and with the app's own policy: what lies beside the page loads, voice
// capture's worklet included, and nothing else does, however a script or an element asks for it.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const MAIN = String.raw`
  const { app, BrowserWindow, net, session } = require("electron");
  const { join } = require("node:path"), { pathToFileURL } = require("node:url");
  const { keepPageToItsFolder } = require("./files.cjs");
  app.setPath("userData", join(__dirname, "profile"));
  app.commandLine.appendSwitch("disable-gpu");
  const page = pathToFileURL(join(__dirname, "app ü", "index.html")).href;
  app.whenReady().then(async () => {
    keepPageToItsFolder(session.defaultSession, page);
    const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadURL(page);
    const run = source => window.webContents.executeJavaScript(source, true);
    const at = (...names) => JSON.stringify(pathToFileURL(join(__dirname, ...names)).href);
    const load = (tag, key, url) => run("new Promise(done => { const e = document.createElement('" + tag + "'); e.onload = () => done('loaded'); e.onerror = () => done('closed'); e." + key + " = " + url + ";" +
      (tag === "link" ? "e.rel = 'stylesheet';" : "") + "document.head.append(e); setTimeout(() => done('closed'), 1500); })");
    const read = url => run("fetch(" + url + ").then(r => r.text()).then(() => 'loaded').catch(() => 'closed')");
    const worker = url => run("new Promise(done => { try { const w = new Worker(" + url + "); w.onmessage = () => done('loaded'); w.onerror = () => done('closed'); } catch { done('closed'); } setTimeout(() => done('closed'), 1500); })");
    const result = {
      own: { script: await run("window.own"), style: await load("link", "href", at("app ü", "own.css")), picture: await load("img", "src", at("app ü", "own.png")), read: await read(at("app ü", "own.txt")),
        worklet: await run("new OfflineAudioContext(1, 1, 44100).audioWorklet.addModule(" + at("app ü", "own.js") + ").then(() => 'loaded', error => error.message)") },
      other: { script: await load("script", "src", at("other.js")), style: await load("link", "href", at("other.css")), picture: await load("img", "src", at("other.png")), frame: await run("new Promise(done => { const f = document.createElement('iframe'); f.src = " + at("other.html")
          + "; f.onload = () => { try { done(f.contentDocument.body.innerText.includes('framed') ? 'loaded' : 'closed'); } catch { done('closed'); } }; document.body.append(f); setTimeout(() => done('closed'), 1500); })"),
        read: await read(at("other.txt")), above: await read(JSON.stringify(new URL("../other.txt", page).href)), worker: await worker(at("other.js")) },
      worker: await worker(at("app ü", "own.js")),
      ran: await run("window.other === undefined ? 'no' : 'yes'"),
      // Since Electron 45 the rule holds for this process too: what it hands the window it reads itself (mediaProtocol.ts).
      main: await net.fetch(pathToFileURL(join(__dirname, "other.txt")).href).then(r => r.text(), () => "closed"),
    };
    process.stdout.write("PAGE_FILES:" + JSON.stringify(result) + "\n");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
`;

it("loads what lies beside the page and no other file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-page-files-"));
  try {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await mkdir(join(directory, "app ü"));
    const page = await readFile(join(repo, "src/renderer/index.html"), "utf8");
    await writeFile(join(directory, "app ü", "index.html"), page.replace('type="module" src="/index.tsx"', 'src="own.js"'));
    const script = (name: string): string => `if (typeof window !== "undefined") window.${name} = "loaded"; else if (typeof postMessage === "function") postMessage("ran");`;
    for (const [folder, name] of [["app ü", "own"], ["", "other"]] as const) {
      await writeFile(join(directory, folder, `${name}.js`), script(name));
      await writeFile(join(directory, folder, `${name}.css`), "p { color: red }");
      await writeFile(join(directory, folder, `${name}.png`), png);
      await writeFile(join(directory, folder, `${name}.txt`), "invented words");
    }
    await writeFile(join(directory, "other.html"), "<p>framed</p>");
    await writeFile(join(directory, "main.cjs"), MAIN);
    await build({ entryPoints: [join(repo, "src/main/shellFiles.ts")], platform: "node", format: "cjs", bundle: true, outfile: join(directory, "files.cjs") });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [join(directory, "main.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { errors += String(chunk); });
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("exit", done); });
    expect(code, errors).toBe(0);
    expect(JSON.parse(/^PAGE_FILES:(.+)$/m.exec(output)![1]!)).toEqual({
      own: { script: "loaded", style: "loaded", picture: "loaded", read: "loaded", worklet: "loaded" },
      other: { script: "closed", style: "closed", picture: "closed", frame: "closed", read: "closed", above: "closed", worker: "closed" },
      worker: "closed", ran: "no", main: "closed",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
