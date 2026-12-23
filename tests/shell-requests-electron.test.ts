// The guard in front of the window's requests (src/main/trustedSender.ts), in Electron: the shell document is answered, before
// and after a reload and with a fragment in its address, and nothing else is, whatever holds the same preload.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const MAIN = String.raw`
  const { app, BrowserWindow, ipcMain } = require("electron");
  const { join } = require("node:path");
  const { pathToFileURL } = require("node:url");
  const { guardShellRequests, shellDocumentUrl } = require("./guard.cjs");
  app.setPath("userData", join(__dirname, "profile"));
  app.commandLine.appendSwitch("disable-gpu");
  const shellUrl = shellDocumentUrl(true, join(__dirname, "Ägenc (x86) #1", "index.html"));
  let shell = null, ran = 0;
  guardShellRequests(ipcMain, () => shell, shellUrl);
  ipcMain.handle("ask", (_event, value) => { ran += 1; return "answered " + value; });
  // The preload in every frame, so that a frame inside the window can ask at all.
  const open = () => new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
    nodeIntegrationInSubFrames: true, preload: join(__dirname, "preload.cjs") } });
  const ask = frame => frame.executeJavaScript("ask('x')");
  app.whenReady().then(async () => {
    const seen = {};
    shell = open();
    await shell.loadURL(shellUrl);
    seen.shell = await ask(shell.webContents.mainFrame);
    const inner = shell.webContents.mainFrame.frames[0];
    seen.innerSameFile = inner.url === shellUrl + "?inner";
    seen.inner = await ask(inner);
    await shell.webContents.executeJavaScript("location.hash = 'part'");
    seen.fragment = [shell.webContents.mainFrame.url === shellUrl + "#part", await ask(shell.webContents.mainFrame)];
    const reloaded = new Promise(done => shell.webContents.once("did-finish-load", done));
    shell.webContents.reload();
    await reloaded;
    seen.reloaded = await ask(shell.webContents.mainFrame);
    const other = open();
    await other.loadURL(shellUrl);
    seen.otherWindow = await ask(other.webContents.mainFrame);
    await shell.loadURL(pathToFileURL(join(__dirname, "other.html")).href);
    seen.otherDocument = await ask(shell.webContents.mainFrame);
    seen.ran = ran;
    process.stdout.write("SHELL_REQUESTS:" + JSON.stringify(seen) + "\n");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
`;

it("answers the shell document's main frame and nothing else", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-shell-requests-"));
  try {
    await mkdir(join(directory, "Ägenc (x86) #1"));
    const page = "<!doctype html><meta charset=utf-8><body><script>if (!location.search) { const f = document.createElement('iframe'); f.src = 'index.html?inner'; document.body.append(f); }</script>";
    await writeFile(join(directory, "Ägenc (x86) #1", "index.html"), page);
    await writeFile(join(directory, "other.html"), "<!doctype html><body>");
    await writeFile(join(directory, "preload.cjs"), `const { contextBridge, ipcRenderer } = require("electron");
      contextBridge.exposeInMainWorld("ask", value => ipcRenderer.invoke("ask", value).catch(error => "refused: " + error.message));`);
    await writeFile(join(directory, "main.cjs"), MAIN);
    await build({ entryPoints: [join(repo, "src/main/trustedSender.ts")], platform: "node", format: "cjs", bundle: true, outfile: join(directory, "guard.cjs") });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [join(directory, "main.cjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { errors += String(chunk); });
    const code = await new Promise<number | null>((done, fail) => { child.once("error", fail); child.once("exit", done); });
    expect(code, errors).toBe(0);
    const seen = JSON.parse(/^SHELL_REQUESTS:(.+)$/m.exec(output)![1]!) as Record<string, unknown>;
    const refused = expect.stringMatching(/^refused: .*only answered in AgenC Desktop's own window/);
    expect(seen).toEqual({
      shell: "answered x", innerSameFile: true, inner: refused, fragment: [true, "answered x"], reloaded: "answered x",
      otherWindow: refused, otherDocument: refused, ran: 3,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
