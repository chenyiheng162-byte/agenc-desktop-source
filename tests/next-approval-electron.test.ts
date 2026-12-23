// A request that is answered makes room for the next one at once: the one that waited behind it, or the one the agent's next call
// brings. The second click of a double click, or a second key press, then lands on a request nobody has read, and allows nothing.
// A click a moment later does.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const PAGE = String.raw`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { App } from './src/renderer/src/App.tsx';
  import { installDevMock } from './src/renderer/src/devMock.ts';
  import '@xterm/xterm/css/xterm.css';
  import './src/renderer/chatStyles.ts';
  localStorage.setItem('agenc-desktop:session-meta', JSON.stringify({ 'mock-session-1': { title: 'Requests' } }));
  installDevMock();
  window.agenc.platform = 'linux';
  window.agenc.timeline = location.hash === '#chat';
  window.agenc.providerStatus = async () => [{ provider: 'deepseek', usable: true, status: 'usable' }];
  window.answers = [];
  // As the main process does it: an answered request leaves at once, and the agent's next call can ask right after.
  const answered = kind => async (pendingId, answer) => {
    window.answers.push(pendingId);
    window.__mockEmit(kind === 'permission' ? { kind: 'permission-resolved', pendingId, decision: answer } : { kind: 'elicitation-resolved', pendingId });
    const next = window.next;
    window.next = undefined;
    if (next) setTimeout(next, 40);
    return true;
  };
  window.agenc.permissionRespond = answered('permission');
  window.agenc.elicitationRespond = answered('question');
  window.ask = pendingId => window.__mockEmit({ kind: 'permission-request', permission: { pendingId, requestId: pendingId, sessionId: 'mock-session-1',
    toolName: 'exec_command', permissions: [], input: { cmd: 'echo ' + pendingId }, restored: true } });
  // An MCP server's question belongs to a turn.
  const turn = { sessionId: 'mock-session-1', operationId: 'op-1', clientMessageId: 'message-1' };
  window.form = pendingId => {
    window.__mockEmit({ kind: 'turn-state', turn: { ...turn, phase: 'streaming', startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [] } });
    window.__mockEmit({ kind: 'elicitation-request', elicitation: { ...turn, pendingId, kind: 'mcp', serverName: 'files', mcpMessage: 'Move the old files?', mcpMode: 'form', mcpFields: [] } });
  };
  createRoot(document.getElementById('root')).render(<App />);
`;

const MAIN = String.raw`
  const { app, BrowserWindow } = require('electron'), path = require('node:path');
  app.setPath('userData', path.join(__dirname, 'profile'));
  app.commandLine.appendSwitch('disable-gpu');
  app.on('window-all-closed', () => {});
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const YES = 'button.permission-decision[data-permission-choice="1"]:not(:disabled)';
  app.whenReady().then(async () => {
    const out = {};
    try {
      for (const look of ['chat', 'old']) {
        const win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true } });
        win.webContents.session.webRequest.onBeforeRequest((request, answer) => answer({ cancel: !/^(file|data|blob|devtools):/i.test(request.url) }));
        const js = source => win.webContents.executeJavaScript('(async () => {' + source + '})()', true);
        const until = async test => {
          for (let i = 0; i < 200; i++) { if (await js('return !!(' + test + ')')) return; await pause(25); }
          throw Error(look + ' look, missing ' + test + ' in ' + await js('return document.body.innerText.slice(-900)'));
        };
        const spot = () => js('const box = document.querySelector(' + JSON.stringify(YES) + ')?.getBoundingClientRect(); return box ? { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } : null;');
        // The card's yes once the card has risen into place, or nothing when no card waits.
        const place = async () => {
          let at = null;
          for (let still = 0, looks = 0; still < 8 && looks < 60; looks++) { await pause(50); const now = await spot(); still = now && at && now.x === at.x && now.y === at.y ? still + 1 : 0; at = now; }
          return at;
        };
        // As a mouse and a keyboard do it: whatever is there now gets it.
        const click = async at => { if (at) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 }); await pause(150); };
        const press = async key => { for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: key }); await pause(150); };
        const answers = () => js('return window.answers.splice(0);');
        await win.loadFile(path.join(__dirname, 'index.html'), { hash: look });
        await until('document.querySelector("[data-session-id=mock-session-1] .session-item-main")');
        await js('document.querySelector("[data-session-id=mock-session-1] .session-item-main").click()');
        await until('document.querySelector(".composer textarea")');

        // The second one comes right after the first one's answer, most often in the same place: the next click is on its yes.
        await js('window.next = () => ask("two"); ask("one");');
        await click(await place());
        await until('document.querySelector(' + JSON.stringify(YES) + ')');
        await click(await spot());
        const following = { doubled: await answers() };
        await pause(700);
        await click(await place());
        following.later = await answers();
        await pause(700);

        // Both wait already, and the second press comes from the keyboard.
        let keyed;
        if (look === 'old') {
          await js('ask("three"); ask("four"); document.activeElement?.blur();');
          await place();
          await press('1');
          await press('1');
          keyed = await answers();
          await pause(700);
          await press('1');
          keyed = { doubled: keyed, later: await answers() };
          await pause(700);
        }

        // A question of an MCP server takes the place of an approval.
        await js('window.next = () => form("form"); ask("five");');
        await click(await place());
        const accept = 'document.querySelector(".dialog-actions .btn-primary:not(:disabled)")';
        await until(accept);
        await js(accept + '.click();');
        const form = { doubled: await answers() };
        await pause(700);
        await js(accept + '?.click();');
        form.later = await answers();
        await pause(700);

        // A no lets nothing run: it counts at once.
        await js('window.next = () => ask("seven"); ask("six");');
        await click(await place());
        const no = 'document.querySelector("button.permission-decision.deny:not(:disabled)")';
        await until(no);
        await js(no + '.click();');
        const refused = await answers();
        out[look] = { following, keyed, form, refused };
        win.destroy();
      }
      await new Promise(done => process.stdout.write('RESULT:' + JSON.stringify(out) + '\n', done));
      app.exit(0);
    } catch (error) { process.stderr.write(String(error && error.stack || error)); app.exit(1); }
  });
`;

interface Pressed { readonly doubled: string[]; readonly later: string[] }

it("takes the second click of a double click for no answer to the next request, in both looks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "next-approval-"));
  try {
    await build({
      stdin: { contents: PAGE, resolveDir: repo, loader: "tsx" },
      bundle: true, format: "iife", platform: "browser", outfile: join(directory, "page.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="page.css"></head><body><div id="root"></div><script src="page.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), MAIN);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
      child.stdout.on("data", chunk => { text += String(chunk); });
      child.stderr.on("data", chunk => { text += String(chunk); });
      child.on("error", fail);
      child.on("close", code => { clearTimeout(timer); if (code === 0) done(text); else fail(Error(text.slice(-3000))); });
    });
    const seen = JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7)) as
      Record<"chat" | "old", { following: Pressed; keyed?: Pressed; form: Pressed; refused: string[] }>;
    for (const look of ["chat", "old"] as const) {
      expect(seen[look].following, look).toEqual({ doubled: ["one"], later: ["two"] });
      expect(seen[look].form, look).toEqual({ doubled: ["five"], later: ["form"] });
      expect(seen[look].refused, look).toEqual(["six", "seven"]);
    }
    expect(seen.old.keyed).toEqual({ doubled: ["three"], later: ["four"] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 70_000);
