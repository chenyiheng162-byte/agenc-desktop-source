// Two requests of a remote computer wait. Once the first is answered the second moves into its place, and the second click of a
// double click lands on it before anybody has read it: it is no answer. A click a moment later is one.
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

const FIXTURE = String.raw`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { SshConnections } from './src/renderer/src/components/connections/SshConnections.tsx';
  let waiting = ['one', 'two'];
  const answered = [];
  const host = { id: 'a', label: 'Computer A', target: 'host-a', status: 'connected', error: null };
  Object.assign(window.agenc, {
    sshList: async () => [host],
    sshSessions: async () => ({ sessions: [{ sessionId: 'task', title: 'Task', workspaceId: 'Work', status: 'running' }] }),
    sshTranscript: async () => ({ sessionId: 'task', messages: [], activeTurnId: null }),
    sshApprovals: async () => waiting.map(requestId => ({ sessionId: 'task', requestId, toolName: 'exec_command', reason: 'Run it?', input: 'echo ' + requestId })),
    sshApprove: async ({ requestId, allow }) => { answered.push(requestId + (allow ? ' allowed' : ' denied')); waiting = waiting.filter(id => id !== requestId); },
  });
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const until = async test => { for (let i = 0; i < 150; i++) { if (test()) return; await pause(20); } throw new Error('Not there: ' + test + document.body.innerText); };
  window.measure = async () => {
    flushSync(() => createRoot(document.getElementById('root')).render(<SshConnections />));
    const button = name => [...document.querySelectorAll('.ssh-approval button')].find(node => node.textContent === name);
    await until(() => document.querySelector('.ssh-host-list button'));
    document.querySelector('.ssh-host-list button').click();
    await until(() => document.querySelectorAll('.ssh-approval').length === 2 && !button('Allow once').disabled);
    button('Allow once').click();
    // The list is read again right after the answer.
    await until(() => document.querySelectorAll('.ssh-approval').length === 1 && !button('Allow once').disabled);
    button('Allow once').click();
    await pause(100);
    const doubled = [...answered];
    await pause(700);
    button('Allow once')?.click();
    await pause(100);
    return { doubled, later: [...answered] };
  };
`;

it("takes the second click of a double click for no answer to the next request of a remote computer", async () => {
  const { dark } = await measureInLook<{ doubled: string[]; later: string[] }>(FIXTURE, { dark: "platform-mac theme-dark tl-motion tl-look" });
  expect(dark).toEqual({ doubled: ["one allowed"], later: ["one allowed", "two allowed"] });
}, 60_000);
