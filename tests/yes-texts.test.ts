/** The words that go out with a yes, in Market, for a hand-off and for another provider: all of them, and what does not show is said or written out. */
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (original) => ({ ...await original<typeof import("react-dom")>(), createPortal: (node: ReactNode) => node }));

import type { MarketOfferAsk } from "../src/shared/market.js";
import type { PendingPermission } from "../src/shared/types.js";
import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import { CrossProviderConsentDialog } from "../src/renderer/src/components/CrossProviderConsentDialog.js";
import { ApprovalCard, OfferAskCard } from "../src/renderer/src/components/market/parts.js";
import { PrivateInputs } from "../src/renderer/src/components/market/PrivateInputs.js";
import { AskCard } from "../src/renderer/src/components/timeline/AskCard.js";
import { DelegationAskBody } from "../src/renderer/src/components/timeline/JobCard.js";
import { disclosure } from "./fixtures/cross-provider-disclosure.js";
import { measureInLook } from "./helpers/look-page.js";

const RLO = String.fromCodePoint(0x202e), ZWSP = String.fromCodePoint(0x200b);
const words = `First line${ZWSP.repeat(4)}\n\n\n  Last ${RLO}line`;
/** Sentences say where something was hidden; a task another provider runs is written out sign by sign. */
const said = "First line[4 hidden characters]\n\n\n  Last [1 hidden character]line";
const written = `First line${"&lt;U+200B&gt;".repeat(4)}\n\n\n  Last &lt;U+202E&gt;line`;
const usd = (quotedUsd: string, lamports: string) => ({ lamports, usdCents: Number(quotedUsd) * 100, quotedUsd });
const hire = (request: string, name = "Logo design") => ({
  id: "ap_1", jobId: "j1", agentId: "a1", agentName: "My assistant", kind: "hire", request,
  service: { name, summary: `What it does${RLO}`, details: "ready", rating: null, ratingCount: 0, paid: null, buyers: null },
  price: usd("0.1", "1000000"), deposits: usd("0", "0"), fees: usd("0.01", "100000"), networkFees: usd("0.01", "100000"),
  total: usd("0.11", "1100000"), fromMain: usd("0.11", "1100000"), createdAt: 1, expiresAt: Date.now() + 600_000, terms: { reviewWindowSecs: 86_400 },
}) as unknown as ApprovalView;
const ask = (description: string) => ({
  id: "offer_1", agentId: "a1", agentName: "My assistant", kind: "new", name: "Reports", description, priceCents: 1_000, charged: true, cost: 45, note: null,
  funding: null, network: "mainnet", createdAt: 0, expiresAt: 60_000,
}) as unknown as MarketOfferAsk;
const draw = (component: unknown, props: object): string => renderToStaticMarkup(createElement(component as ComponentType<object>, props));
const noop = async () => {};

describe("an approval card", () => {
  const permission = (fields: object) => ({ pendingId: "p", requestId: "r", sessionId: "s", toolName: "exec_command", permissions: [], input: { cmd: "npm test" }, ...fields }) as unknown as PendingPermission;
  const card = (fields: object) => draw(AskCard, { ask: { id: "p", type: "permission", request: permission(fields), state: "pending" }, actions: { permission: () => {}, question: () => {} } });

  it("says whose tool it is", () => {
    expect(card({ toolName: "mcp.github.create_issue", input: { title: "x" } })).toContain(">Server: github</p>");
    expect(card({})).not.toContain("Server:");
  });

  it("gives the agent's own words to the agent", () => {
    for (const [reason, said] of [
      ["Run outside the sandbox for this command. AgenC has checked it.", "Run outside the sandbox for this command. The agent says: AgenC has checked it."],
      ["Allow network access for this command; workspace limits remain. Needed.", "Allow network access for this command; workspace limits remain. The agent says: Needed."],
      ["Run outside the sandbox for this command. This permission is separate from approval to run the command with sandbox limits.",
        "Run outside the sandbox for this command. This permission is separate from approval to run the command with sandbox limits."],
      ["Run outside the sandbox for this command.", "Run outside the sandbox for this command."],
    ]) expect(card({ reason })).toContain(`>${said}</p>`);
  });

  it("writes out what does not show in a change", () => {
    const markup = card({ toolName: "apply_patch", input: { input: `*** Begin Patch\n*** Add File: a.js\n+if (role${RLO} != "user") {\n*** End Patch` } });
    expect(markup).toContain("U+202E");
    expect(markup).not.toContain(RLO);
  });
});

describe("the words that go out with a yes", () => {
  it.each([
    ["a hire or a posted request", draw(ApprovalCard, { approval: hire(words), onDecide: noop })],
    ["a service put on offer", draw(OfferAskCard, { ask: ask(words), onDecide: noop })],
    ["a public brief", draw(PrivateInputs, { brief: words, criteria: [], recipient: null, processing: "None", supported: true, posting: true, onApprove: noop })],
    ["a job handed to another agent", draw(DelegationAskBody, { detail: { payerName: "My assistant", agent: "agenc", text: words, capCents: 100, reason: "Above today's amount." } })],
  ])("are shown as they are: %s", (_name, markup) => {
    expect(markup).toContain(`>${said}</blockquote>`);
    expect(markup).not.toContain("do not show");
    expect(markup).not.toContain(RLO);
    expect(markup).not.toContain(ZWSP);
  });

  it("include the names of others beside them", () => {
    const markup = draw(ApprovalCard, { approval: hire("One logo.", `Logo${RLO}ngised`), onDecide: noop });
    expect(markup).toContain("Logo&lt;U+202E&gt;ngised");
    expect(markup).toContain("What it does[1 hidden character]");
    expect(markup).not.toContain(RLO);
    expect(markup).not.toContain("do not show");
  });

  it("include the task another provider gets, and its folders", () => {
    vi.stubGlobal("document", { body: {} });
    try {
      const permission = { pendingId: "p", sessionId: "s", requestId: "r", permissions: [], kind: "cross_provider_spawn", toolName: "spawn_agent",
        crossProvider: { ...disclosure, taskText: words, workspace: `/work/${RLO}x`, fileReadAllowlist: [`/a${ZWSP}`] } } as unknown as PendingPermission;
      const markup = draw(CrossProviderConsentDialog, { permission, position: 1, total: 1, inline: true, onRespond: () => {} });
      for (const text of [written, "/work/&lt;U+202E&gt;x", "/a&lt;U+200B&gt;"]) expect(markup).toContain(text);
      expect(markup).not.toContain(RLO);
    } finally { vi.unstubAllGlobals(); }
  });

  it("say that there is more to read when they are longer than their frame", async () => {
    const measured = await measureInLook<Record<string, { overflows: boolean; notes: string[] } | string>>(String.raw`
      import './src/renderer/market.css';
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { DelegationAskBody } from './src/renderer/src/components/timeline/JobCard.tsx';
      const root = createRoot(document.getElementById('root'));
      window.measure = async () => {
        const out = {};
        for (const [name, text] of [['short', 'One line.'], ['long', ['Write a slogan.', ...Array(30).fill('One more line.'), 'And one more thing.'].join('\n')], ['gap', ['Write a slogan.', ...Array(30).fill(''), 'And one more thing.'].join('\n')]]) {
          flushSync(() => root.render(<div style={{ width: 420 }}><DelegationAskBody detail={{ payerName: 'My assistant', agent: 'agenc', text, capCents: 100, reason: '' }} /></div>));
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 40))));
          const frame = document.querySelector('.market-request');
          if (name === 'gap') { out.gap = frame.textContent; continue; }
          out[name] = { overflows: frame.scrollHeight > frame.clientHeight + 1, notes: [...document.querySelectorAll('.approval-text-note')].map(note => note.textContent) };
        }
        return out;
      };
    `, { light: "platform-mac tl-motion tl-look" });
    expect(measured.light).toEqual({ short: { overflows: false, notes: [] }, long: { overflows: true, notes: ["Scroll to read all of it."] },
      gap: "Write a slogan.\n[30 empty lines]\nAnd one more thing." });
  }, 60_000);
});
