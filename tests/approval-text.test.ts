/** What a card shows of the thing a person says yes to: all of it, with its lines, and what does not show by itself written out. */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-dom", async (original) => ({ ...await original<typeof import("react-dom")>(), createPortal: (node: ReactNode) => node }));

import type { PendingElicitation, PendingPermission } from "../src/shared/types.js";
import { commandLine, exactText, readableText, spellOutHidden } from "../src/shared/exactText.js";
import { AgentsPane } from "../src/renderer/src/components/AgentsPane.js";
import { approvalSubject, approvalTerms } from "../src/renderer/src/components/approvalText.js";
import { ElicitationDialog } from "../src/renderer/src/components/ElicitationDialog.js";
import { PermissionDialog } from "../src/renderer/src/components/PermissionDialog.js";
import { AskCard, askTitle } from "../src/renderer/src/components/timeline/AskCard.js";

const RLO = "‮", ZWSP = "​", NBSP = " ";
const base: PendingPermission = { pendingId: "p1", requestId: "r1", sessionId: "s1", toolName: "exec_command", permissions: [] };
const asks = (fields: Partial<PendingPermission>): PendingPermission => ({ ...base, ...fields });
const command = "npm test # runs the tests\ntouch build/marker";

/** The text of the first element with this class, as the browser would hold it. */
function textOf(markup: string, className: string): string | null {
  const found = new RegExp(`<(\\w+)[^>]*class="${className}"[^>]*>([\\s\\S]*?)</\\1>`).exec(markup)?.[2];
  return found === undefined ? null : found.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
}
const sheet = (permission: PendingPermission): string => {
  vi.stubGlobal("document", { body: {} });
  return renderToStaticMarkup(createElement(PermissionDialog, { permission, onRespond: () => {} }));
};
const card = (permission: PendingPermission, cwd?: string): string => renderToStaticMarkup(createElement(AskCard, {
  ask: { id: permission.pendingId, type: "permission", request: permission, state: "pending" }, actions: { permission: () => {}, question: () => {} }, cwd,
}));
const pane = (permission: PendingPermission): string => renderToStaticMarkup(createElement(AgentsPane, {
  items: [], turnActive: false, wide: false, onToggleWide: () => {}, onClose: () => {}, onRespondPermission: () => {},
  permissions: [{ ...permission, subAgent: { sessionId: "child", agentPath: "/root/child" } }],
}));
const open = (markup: string): boolean => /class="perm-sheet-drawer open"/.test(markup);

afterEach(() => { vi.unstubAllGlobals(); });

describe("text written out", () => {
  it("keeps lines and tabs and writes out what does not show", () => {
    expect(exactText(command)).toBe(command);
    expect(exactText("a\r\nb\rc\td")).toBe("a\nb<U+000D>c\td");
    expect(exactText(`a${RLO}b${ZWSP}c⁦d­e﻿f\u{e0041}g\u{e0100}h\u001b[2K`)).toBe("a<U+202E>b<U+200B>c<U+2066>d<U+00AD>e<U+FEFF>f<U+E0041>g<U+E0100>h<U+001B>[2K");
    // A blank that is no space does not end a word in a shell.
    expect(exactText(`rm${NBSP}-r　x⠀y`)).toBe("rm<U+00A0>-r<U+3000>x<U+2800>y");
    expect(spellOutHidden("one\ntwo")).toBe("one<U+000A>two");
  });
  it("leaves every ordinary text alone, emoji and other scripts included", () => {
    for (const text of ["git commit -m \"⚠️ fix ✔️ 👨‍👩‍👧 1️⃣ 👍🏽\"", "echo 'ünïcode 日本語 שלום é ñ'", "  indented\n\n\tand tabbed  "]) expect(exactText(text)).toBe(text);
    // Sentences also keep the blanks and joiners that writing needs.
    for (const text of ["می‌خواهم", `10${NBSP}000 €`, "नमस्‍ते"]) expect(readableText(text)).toBe(text);
    expect(readableText(`View${RLO}troper`)).toBe("View<U+202E>troper");
    expect(readableText(`12${ZWSP}34`)).toBe("12<U+200B>34");
  });
  it("quotes the words of a command where a shell would need it", () => {
    expect(commandLine(["bash", "-lc", "rm -r 'a b'", ""])).toBe(`bash -lc 'rm -r '\\''a b'\\''' ''`);
  });
});

describe("what a yes is about", () => {
  it("is the whole command, typed text, file, address or search", () => {
    expect(approvalSubject({ cmd: `  ${command}` })).toBe(`  ${command}`);
    expect(approvalSubject({ command: ["touch", "a b"] })).toBe("touch 'a b'");
    expect(approvalSubject({ session_id: 1, chars: "y\n" })).toBe("y\n");
    expect(approvalSubject({ file_path: "/work/a\nb" })).toBe("/work/a\nb");
    expect(approvalSubject("*** Begin Patch\n")).toBe("*** Begin Patch\n");
    for (const input of [{}, null, undefined, "", [], { command: "" }, { command: [] }, { other: 1 }]) expect(approvalSubject(input)).toBeNull();
  });
  it("names the folder, the shell, the host and the extra access a call asks for", () => {
    expect(approvalTerms({ cmd: "ls", workdir: "/work/app/" }, "/work/app")).toEqual([]);
    expect(approvalTerms({ cmd: "ls", workdir: `/work/${RLO}x`, shell: "./sh", detach: true,
      additional_permissions: { network: { enabled: true }, file_system: { read: ["/etc"], write: ["/srv", "/opt"] } } }, "/work/app"))
      .toEqual(["Folder: /work/<U+202E>x", "Shell: ./sh", "Network access", "Read access: /etc", "Write access: /srv, /opt", "Keeps running after this chat"]);
    expect(approvalTerms({ command: "ls", additionalPermissions: { fileSystem: { write: ["/srv"] } } })).toEqual(["Write access: /srv"]);
    expect(approvalTerms({ url: "https://trusted.test@other.test/a" })).toEqual(["Host: other.test"]);
    expect(approvalTerms({ url: "https://аpple.test/a" })).toEqual(["Host: xn--pple-43d.test"]);
    expect(approvalTerms({ url: "https://Site.test/a" })).toEqual([]);
  });
});

describe("the approval cards", () => {
  const hidden = `echo ok${RLO}${ZWSP}\n\n  touch${NBSP}x`;
  const shown = "echo ok<U+202E><U+200B>\n\n  touch<U+00A0>x";
  it.each([["the sheet", sheet, "permission-request-summary"], ["the chat's card", card, "permission-request-summary"],
    ["the agents pane", pane, "agents-approval-summary"]] as const)("%s shows every line and writes out what does not show", (_name, draw, className) => {
    expect(textOf(draw(asks({ input: { command } })), className)).toBe(command);
    const markup = draw(asks({ input: { cmd: hidden } }));
    expect(textOf(markup, className)).toBe(shown);
    expect(markup).toContain("Characters that do not show are written out, like &lt;U+202E&gt;.");
    expect(markup).not.toContain(RLO);
    expect(markup).not.toContain(ZWSP);
    // Nothing is said about ordinary text, one that spells a code point itself included.
    for (const text of [command, "echo '<U+202E>'"]) expect(draw(asks({ input: { cmd: text } }))).not.toContain("do not show");
    // Where it runs and why, in each of them.
    const more = draw(asks({ input: { cmd: "ls", shell: "/work/sh" }, reason: "Run outside the sandbox for this command. Needed." }));
    expect(more).toContain("Shell: /work/sh");
    expect(more).toContain("Run outside the sandbox for this command. The agent says: Needed.");
  });
  it("opens the details of a call the card cannot put into words", () => {
    for (const draw of [sheet, card]) {
      expect(open(draw(asks({ input: { command } }))), "a command").toBe(false);
      // One field of a tool the card does not know says nothing about the others.
      expect(open(draw(asks({ toolName: "mcp.store.run", input: { query: "list", sql: "drop table x" } })))).toBe(true);
      expect(open(draw(asks({ toolName: "system.move", input: { source: "/a", destination: "/b" } })))).toBe(true);
      expect(draw(asks({ toolName: "mcp.store.run", input: {} }))).not.toMatch(/perm-sheet-drawer open/);
    }
    // A change the card draws itself needs no second copy.
    expect(open(card(asks({ toolName: "apply_patch", input: { input: "*** Begin Patch\n*** Add File: a\n+x\n*** End Patch" } })))).toBe(false);
    expect(open(card(asks({ toolName: "apply_patch", input: { paths: ["/work/a"] } })))).toBe(false);
    const markup = card(asks({ toolName: "mcp.store.run", input: { sql: `drop${RLO}` } }));
    expect(markup).toContain("drop&lt;U+202E&gt;");
  });
  it("says in the agents pane what a sub-agent's write does to a file", () => {
    const markup = pane(asks({ toolName: "Write", input: { file_path: "/work/a", content: "x" }, fileWritePreview: { kind: "existing", content: "1\n2" } }));
    expect(markup).toContain("Overwrites an existing file (2 lines).");
    expect(markup).toContain("<summary>Details</summary>");
  });
  it("keeps the record of an ended request as it was asked", () => {
    const title = (permission: PendingPermission) => askTitle({ id: "p1", type: "permission", request: permission, state: "expired" });
    expect(title(asks({ input: { cmd: `a${RLO}\nb` } }))).toBe("Command: a<U+202E>\nb");
    expect(title(asks({ input: { command: ["touch", "a b"] } }))).toBe("Command: touch 'a b'");
  });
});

describe("a question's words", () => {
  it("are written out, and the answer stays what the agent offered", () => {
    const label = `Keep${RLO}`;
    const questions = [{ question: `Which${ZWSP}one?`, header: `He${RLO}ad`, options: [{ label, description: `d${RLO}`, preview: `p${RLO}\nq` }, { label: "Other" }] }];
    const markup = sheet(asks({ toolName: "AskUserQuestion", input: { questions } }));
    for (const text of ["Which&lt;U+200B&gt;one?", "He&lt;U+202E&gt;ad", "Keep&lt;U+202E&gt;", "d&lt;U+202E&gt;", "p&lt;U+202E&gt;\nq"]) expect(markup).toContain(text);
    const dialog = (elicitation: Partial<PendingElicitation>) => renderToStaticMarkup(createElement(ElicitationDialog, { inline: true, onRespond: () => {},
      elicitation: { pendingId: "e1", sessionId: "s1", kind: "request_user_input", ...elicitation } }));
    expect(dialog({ questions: [{ id: "one", question: `Q${RLO}`, options: [{ label }] }] })).toContain("Q&lt;U+202E&gt;");
    const form = dialog({ kind: "mcp", mcpMode: "form", serverName: `ser${RLO}ver`, mcpMessage: `Say${RLO}\nyes`, mcpFields: [{ name: `na${RLO}me`, type: "string", required: true, description: `de${RLO}` }] });
    for (const text of ["ser&lt;U+202E&gt;ver", "Say&lt;U+202E&gt;\nyes", "na&lt;U+202E&gt;me", "de&lt;U+202E&gt;"]) expect(form).toContain(text);
    expect(markup + form).not.toContain(RLO);
    // An agent that sends no proper choices still gets its card drawn.
    const odd = sheet(asks({ toolName: "AskUserQuestion", input: { questions: [{ question: "Go on?", header: 4, options: ["yes", { label: 7, description: null }] }] } }));
    expect(odd).toContain("Go on?");
    expect(odd).toContain(">7</span>");
  });
});
