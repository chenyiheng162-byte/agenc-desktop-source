// The browser page of an AgenC without a window: two requests wait, and once the first is answered the second takes its place. The
// second click of a double click lands on it before anybody has read it: it is no answer. A click a moment later is one.
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

const FIXTURE = String.raw`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { connect } from './src/renderer/web/bridge.ts';
  import { WebApp } from './src/renderer/web/WebApp.tsx';
  import './src/renderer/web/page.css';
  const answered = [];
  let events, receive;
  const put = event => events.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
  const state = { core: 'ready', folder: '/work', timeline: true, chats: [], models: [{ provider: 'fixture', model: 'fixture' }] };
  // The host this page talks to: an answered request leaves the page's list.
  window.fetch = async (path, init) => {
    if (path === '/api/connect') return new Response(new ReadableStream({ start(controller) { events = controller; put({ kind: 'connected', lease: 'page' }); } }));
    if (path === '/api/decide') {
      const { pendingId, allow } = JSON.parse(init.body);
      answered.push(pendingId + (allow ? ' allowed' : ' denied'));
      put({ kind: 'resolved', pendingId });
      return Response.json(null);
    }
    return Response.json(path === '/api/state' ? state : null);
  };
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const until = async test => { for (let i = 0; i < 150; i++) { if (test()) return; await pause(20); } throw new Error('Not there: ' + test + document.body.innerText); };
  window.measure = async () => {
    const root = createRoot(document.getElementById('root'));
    void connect('', false, status => { if (status === 'connected') root.render(<WebApp subscribe={callback => { receive = callback; }} />); }, event => receive?.(event));
    await until(() => document.querySelector('.composer textarea'));
    for (const pendingId of ['one', 'two']) put({ kind: 'permission', permission: { pendingId, requestId: pendingId, sessionId: 'chat', toolName: 'exec_command', permissions: [], input: { cmd: 'echo ' + pendingId } } });
    const yes = () => document.querySelector('.permission-decision[data-permission-choice="1"]:not(:disabled)');
    const shows = text => document.querySelector('.tl-ask-panel')?.innerText.includes(text) && yes();
    await until(() => shows('echo one'));
    yes().click();
    await until(() => shows('echo two'));
    yes().click();
    await pause(100);
    const doubled = [...answered];
    await pause(700);
    yes()?.click();
    await pause(100);
    return { doubled, later: [...answered] };
  };
`;

it("takes the second click of a double click for no answer to the next request on the browser page", async () => {
  const { dark } = await measureInLook<{ doubled: string[]; later: string[] }>(FIXTURE, { dark: "theme-dark" });
  expect(dark).toEqual({ doubled: ["one allowed"], later: ["one allowed", "two allowed"] });
}, 60_000);
