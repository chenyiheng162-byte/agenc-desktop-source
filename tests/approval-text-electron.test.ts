// The approval card on screen, in both looks, wide and narrow: every line of a command is there to be read before the yes, a long
// one scrolls in its own frame and says so, and the answers stay in the window.
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

const FIXTURE = String.raw`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { PermissionDialog } from './src/renderer/src/components/PermissionDialog.tsx';
  import { AgentsPane } from './src/renderer/src/components/AgentsPane.tsx';
  import { AskCard } from './src/renderer/src/components/timeline/AskCard.tsx';
  const commands = {
    two: "npm test # runs the tests\ntouch build/marker",
    hidden: "echo ok‮​\n\ttouch x",
    wide: "printf '%s' '" + "x".repeat(700) + "' && touch build/marker",
    long: ["npm test", ...Array.from({ length: 120 }, () => ""), "touch build/marker"].join("\n"),
  };
  const host = document.getElementById('root');
  host.innerHTML = '<div id="cards" style="padding:12px"></div><div class="composer" style="position:fixed;left:8px;right:8px;bottom:16px;height:80px;margin:0"></div><div id="sheet"></div>';
  const inline = createRoot(document.getElementById('cards')), sheet = createRoot(document.getElementById('sheet'));
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 40))));
  const ask = (name, extra) => ({ pendingId: name, requestId: name, sessionId: 's1', toolName: 'exec_command', permissions: [], input: { cmd: commands[name] }, ...extra });
  // The words a person can see now: those whose own box lies inside the frame.
  const read = frame => {
    const box = frame.getBoundingClientRect(), node = frame.firstChild, text = node.data, seen = [];
    for (const match of text.matchAll(/\S+/g)) {
      const range = document.createRange(); range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
      if ([...range.getClientRects()].every(r => r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1)) seen.push(match[0]);
    }
    const lineOf = word => { const at = text.indexOf(word), range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + word.length); return Math.round(range.getClientRects()[0].top); };
    const inside = r => r.left >= 0 && r.right <= innerWidth + 1;
    return { text, all: seen.length === [...text.matchAll(/\S+/g)].length, ownLine: lineOf('touch') > lineOf(text.trim().split(/\s/)[0]), overflows: frame.scrollHeight > frame.clientHeight + 1,
      insideWindow: inside(box), notes: [...frame.parentElement.querySelectorAll('.approval-text-note')].map(note => note.textContent) };
  };
  window.measure = async () => {
    const out = {};
    for (const name of Object.keys(commands)) {
      flushSync(() => { inline.render(<AskCard ask={{ id: name, type: 'permission', request: ask(name), state: 'pending' }} actions={{ permission() {}, question() {} }} />); sheet.render(null); });
      await settle();
      const card = read(document.querySelector('#cards .permission-request-summary'));
      flushSync(() => { inline.render(null); sheet.render(<PermissionDialog permission={ask(name)} onRespond={() => {}} />); });
      await settle();
      const frame = document.querySelector('.perm-sheet .permission-request-summary');
      const buttons = [...document.querySelectorAll('.perm-sheet .permission-decision')].map(button => button.getBoundingClientRect());
      const fixed = { ...read(frame), answers: buttons.length, answersOnScreen: buttons.every(r => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth) };
      flushSync(() => { sheet.render(null); inline.render(<AgentsPane items={[]} turnActive={false} wide={false} onToggleWide={() => {}} onClose={() => {}}
        permissions={[ask(name, { subAgent: { sessionId: 'child', agentPath: '/root/child' } })]} onRespondPermission={() => {}} />); });
      await settle();
      out[name] = { card, sheet: fixed, pane: read(document.querySelector('.agents-approval-summary')) };
    }
    return out;
  };
`;
interface Read { text: string; all: boolean; ownLine: boolean; overflows: boolean; insideWindow: boolean; notes: string[] }
type Measured = Record<"two" | "hidden" | "wide" | "long", { card: Read; sheet: Read & { answers: number; answersOnScreen: boolean }; pane: Read }>;

it("shows every line of a command before the yes, in both looks and in a narrow window", async () => {
  const measured = await measureInLook<Measured>(FIXTURE, { chat: "platform-mac tl-motion tl-look", dark: "platform-mac theme-dark tl-motion tl-look", old: "platform-mac" }, { widths: [900, 360] });
  expect(Object.keys(measured)).toHaveLength(6);
  const scroll = "Scroll to read all of it.", written = "Characters that do not show are written out, like <U+202E>.";
  for (const [look, commands] of Object.entries(measured)) for (const [name, places] of Object.entries(commands)) for (const [place, read] of Object.entries(places)) {
    const where = `${look}, ${name}, ${place}`;
    expect(read.insideWindow, where).toBe(true);
    if (name === "two" || name === "hidden") {
      expect(read, where).toMatchObject({ all: true, ownLine: true, overflows: false, notes: name === "hidden" ? [written] : [] });
      expect(read.text, where).toBe(name === "two" ? "npm test # runs the tests\ntouch build/marker" : "echo ok<U+202E><U+200B>\n\ttouch<U+00A0>x");
    } else {
      // The chat's card grows to the whole text. The others keep a frame that scrolls, and say so whenever it does.
      if (place === "card") expect(read, where).toMatchObject({ all: true, overflows: false });
      expect(read.notes, where).toEqual(read.overflows ? [scroll] : []);
      if (name === "long" && place !== "card") expect(read.overflows, where).toBe(true);
    }
    if ("answers" in read) expect(read, where).toMatchObject({ answers: 3, answersOnScreen: true });
  }
}, 90_000);
