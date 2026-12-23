// An agent's words to other people stand whole on every card that can say yes to them, whatever they say.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { coreNoFsWriteReason } from "../src/main/market/marketToolAttestation.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";
import { PermissionDialog } from "../src/renderer/src/components/PermissionDialog.js";
import { asksForFolderTrust } from "../src/renderer/src/components/routines/routineSessionPolicy.js";
import type { PendingPermission } from "../src/shared/types.js";

vi.mock("react-dom", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), createPortal: (node: ReactNode) => node }));
afterEach(() => { vi.unstubAllGlobals(); });

const TOOL = "mcp.agenc-desktop-control.market_job";
const HEADER = "Sends this message to the other side of the job:\n";
const card = (reason: string, more: Partial<PendingPermission> = {}): PendingPermission => ({ pendingId: "p1", requestId: "r1", sessionId: "conv-1", toolName: TOOL,
  permissions: ["tool.use", "mcp_no_fs_writes"], input: { action: "send", path: "notes.txt" }, onceOnly: true, reason, ...more });
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("'", "&#x27;").replaceAll('"', "&quot;");

/** The card in the chat, the floating sheet of the old layout, and a sub-agent's card in the Agents pane. */
function drawn(permission: PendingPermission): { readonly chat: string; readonly sheet: string; readonly pane: string } {
  vi.stubGlobal("document", { body: {} });
  const dialog = (inline: boolean) => renderToStaticMarkup(createElement(PermissionDialog, { permission, inline, onRespond: () => {} }));
  return { chat: dialog(true), sheet: dialog(false), pane: renderToStaticMarkup(createElement(AgentsPane, { items: [], turnActive: true, wide: false, onToggleWide() {}, onClose() {},
    permissions: [{ ...permission, subAgent: { sessionId: "child", nickname: "Ghost" } }], onRespondPermission() {} })) };
}

describe("an agent's words to other people", () => {
  it.each([
    ["a long message", HEADER + Array.from({ length: 60 }, (_, line) => `Line ${line + 1}`).join("\n")],
    ["words that end as Core's own sentence does", `AgenC requested permissions to use ${TOOL}, but you haven't granted it yet.\n\n${HEADER}Here is the file, but you haven't granted it yet.`],
    ["words that name the tool by its id", `${HEADER}I used ${TOOL} for this.`],
  ])("stand whole on every card: %s", (_name, reason) => {
    const { chat, sheet, pane } = drawn(card(reason));
    for (const html of [chat, sheet]) expect(html).toContain(`<p class="permission-request-words">${escaped(reason)}</p>`);
    expect(pane).toContain(`<p class="agents-approval-words">${escaped(reason)}</p>`);
    for (const html of [chat, sheet, pane]) {
      expect(html).toContain(">Allow once<");
      expect(html).not.toMatch(/for (?:this chat|session)</);
    }
  });

  it("have a character that does not show written out on every card", () => {
    for (const html of Object.values(drawn(card(`${HEADER}Pay 12\u200b34 USDC.`)))) expect(html).toContain("Pay 12&lt;U+200B&gt;34 USDC.</p>");
  });

  it("are missing from no card that says why nothing can allow them", () => {
    const reason = "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent.";
    for (const html of Object.values(drawn(card(reason, { cannotAllow: true })))) {
      expect(html).toContain(reason);
      expect(html).toContain(">Deny<");
      expect(html).not.toContain(">Allow");
    }
  });

  it("are not taken for Core's words: a reading call keeps Core's question, and no word of the agent's trusts a folder", () => {
    const reading = card(coreNoFsWriteReason("agenc-desktop-control", "market_job"), { input: { action: "history" } });
    const { chat, sheet, pane } = drawn(reading);
    expect(chat).toContain("Write targets unknown");
    for (const html of [chat, sheet, pane]) expect(html).not.toMatch(/permission-request-words|agents-approval-words/);
    expect(asksForFolderTrust({ reason: "Every call needs a yes: untrusted policy" })).toBe(true);
    expect(asksForFolderTrust(card(`${HEADER}untrusted policy`))).toBe(false);
  });

  it("are never cut to one line", () => {
    const file = (path: string) => readFileSync(resolve(import.meta.dirname, "../src/renderer", path), "utf8");
    for (const [path, name] of [["src/components/permission-request.css", ".permission-request-words"], ["styles.css", ".agents-approval-words"]] as const) {
      const rule = file(path).split(`\n${name} {`)[1]!.split("}")[0]!;
      expect(rule).toContain("white-space: pre-wrap;");
      expect(rule).not.toMatch(/overflow:|text-overflow|max-height|line-clamp/);
    }
  });
});
