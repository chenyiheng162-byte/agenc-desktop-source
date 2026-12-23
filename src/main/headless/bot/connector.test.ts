import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { LiveClient } from "./background/ensure.js";
import { IN_THE_CHAT, ON_THE_SCREEN, serveConnector, TO_THE_PERSON, UPDATED, type ConnectorOptions } from "./connector.js";
import { BotFailure, CANNOT_APPROVE, type BotModule, type ToolAnswer } from "./contract.js";
import { decideInChat } from "./words.js";
import { botPaths } from "./paths.js";
import { MODULES, toolsOf } from "./registry.js";

let chat: ReturnType<typeof open> | null = null;
let dir = "";
afterEach(async () => { chat?.input.end(); await chat?.ended; chat = null; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; decideInChat(false); });

/** A wallet with a passphrase of its owner, as the AgenC screen makes one. */
function withPassphrase(): void {
  dir ||= mkdtempSync(join(tmpdir(), "bot-connector-"));
  mkdirSync(join(dir, "home"), { mode: 0o700 });
  writeFileSync(botPaths(join(dir, "home")).config, JSON.stringify({ v: 1, bot: "Bot111111111111111111111111111111111111111" }), { mode: 0o600 });
}

/** A chat on the other end of the pipe, in plain JSON-RPC lines as Grok sends them. */
function open(options: Partial<ConnectorOptions> = {}) {
  dir ||= mkdtempSync(join(tmpdir(), "bot-connector-"));
  const input = new PassThrough(), output = new PassThrough();
  const ended = serveConnector({ paths: botPaths(join(dir, "home")), version: "1.2.3", input, output, ...options });
  const waiting = new Map<number, (message: Record<string, never>) => void>();
  createInterface({ input: output }).on("line", line => { const message = JSON.parse(line); waiting.get(message.id)?.(message); });
  let id = 0;
  const ask = (method: string, params: object = {}) => new Promise<Record<string, any>>((resolve, reject) => {
    waiting.set(++id, message => "error" in message ? reject(new Error(JSON.stringify(message.error))) : resolve((message as { result: never }).result));
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const hello = async () => {
    const result = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chat", version: "1" } });
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return result;
  };
  return { input, ended, ask, hello, tool: (name: string, args = {}) => ask("tools/call", { name, arguments: args }) };
}

function live(answer: () => ToolAnswer | Promise<ToolAnswer>) {
  let close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  const call = vi.fn(async (method: string) => method === "tool.call" ? answer() : {});
  return { call, close, client: { call, close, closed } as unknown as LiveClient };
}
const module: BotModule = { name: "m", tools: [{ name: "market_test", description: "A test.", readOnly: false, input: { n: z.number() },
  run: async () => ({ ok: true, text: "never here" }) }] };

describe("the connector", () => {
  const TOOLS = ["market_open_tasks", "market_find", "market_status", "market_work", "market_buy", "market_sell", "market_answer", "market_wallet"];
  it("offers eight tools, and where a person has no passphrase yet they do everything in the chat", async () => {
    chat = open();
    const { instructions } = await chat.hello() as { instructions: string };
    expect(instructions).toBe(IN_THE_CHAT);
    for (const word of ["never open this computer", "short and in any language", "market_answer", "Never answer for them", "in the language they write to you in"]) expect(instructions).toContain(word);
    expect(instructions).not.toMatch(/AgenC screen|passphrase/);
    const { tools } = await chat.ask("tools/list") as { tools: { name: string; description: string; inputSchema: object }[] };
    expect(tools.map(tool => tool.name)).toEqual(TOOLS);
    for (const tool of tools) expect(tool.description).not.toMatch(/AgenC screen|passphrase/);
    // Some apps hand their model the tools and nothing of the instructions.
    for (const tool of tools) expect(tool.description).toMatch(/ Never answer for them\. Write to them as people do on a phone: at most three plain sentences, nothing bold, no list\.$/);
    expect(JSON.stringify(tools).length).toBeLessThan(22_000);
  });
  it("offers the same tools for a wallet with a passphrase, and they all say that they cannot approve", async () => {
    withPassphrase();
    chat = open();
    expect(await chat.hello()).toMatchObject({ serverInfo: { name: "agenc-market", version: "1.2.3" }, instructions: expect.stringContaining("never a decision about money") });
    const { tools } = await chat.ask("tools/list") as { tools: { name: string; description: string; inputSchema: object }[] };
    expect(tools.map(tool => tool.name)).toEqual(TOOLS);
    for (const tool of tools) expect(tool.description.endsWith(CANNOT_APPROVE)).toBe(true);
    expect(JSON.stringify(tools).length).toBeLessThan(22_000);
  });
  it("starts nothing before a tool is called, and then has the background part make the wallet", async () => {
    const { call, client } = live(() => ({ ok: true, text: "Here." }));
    const connect = vi.fn(async () => client);
    chat = open({ connect });
    await chat.hello();
    await chat.ask("tools/list");
    expect(connect).not.toHaveBeenCalled();
    expect(await chat.tool("market_status")).toMatchObject({ isError: false, structuredContent: { ok: true, text: "Here." } });
    expect(call.mock.calls.map(([method]) => method)).toEqual(["tool.call"]);
  });
  it("passes a call on and reports a notice as said only after the answer was written", async () => {
    const { call, client } = live(() => ({ ok: true, text: "Taken.", data: { job: "job-1" }, notices: [{ id: "paid:A", kind: "paid", at: 1, text: "Payment received." }] }));
    chat = open({ modules: [module], connect: async () => client });
    await chat.hello();
    const answer = await chat.tool("market_test", { n: 1 });
    expect(answer).toMatchObject({ content: [{ text: "Payment received.\nTaken." }, { text: JSON.stringify({ data: { job: "job-1" }, to_the_person: TO_THE_PERSON }), annotations: { audience: ["assistant"] } }],
      structuredContent: { ok: true, data: { job: "job-1" }, notices: [{ kind: "paid", text: "Payment received." }] } });
    await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith("notice.shown", { ids: ["paid:A"] }));
    const [, sent] = call.mock.calls[0] as unknown as [string, { session: string; call: string; args: object }];
    expect(sent).toMatchObject({ name: "market_test", args: { n: 1 }, call: expect.stringContaining(sent.session) });
  });
  it("ends with its last answer once another version has taken its place, and that answer says so", async () => {
    expect(UPDATED).toBe("AgenC was updated. Its tools are there from the person's next message.");
    let now = false, answers: ((answer: ToolAnswer) => void)[] = [];
    const { call, client } = live(() => new Promise<ToolAnswer>(resolve => answers.push(resolve)));
    chat = open({ modules: [module], connect: async () => client, replaced: () => now });
    let ended = false;
    void chat.ended.then(() => { ended = true; });
    await chat.hello();
    const first = chat.tool("market_test", { n: 1 });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]!({ ok: true, text: "One." });
    expect((await first).structuredContent).toEqual({ ok: true, text: "One.", to_the_person: TO_THE_PERSON });
    // The update comes while two calls are on their way. Both get their answer, and the last one ends it.
    const [second, third] = [chat.tool("market_test", { n: 2 }), chat.tool("market_test", { n: 3 })];
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    now = true;
    answers[2]!({ ok: true, text: "Three." });
    expect((await third).structuredContent).toEqual({ ok: true, text: "Three.", to_the_person: TO_THE_PERSON });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(ended).toBe(false);
    answers[1]!({ ok: false, error: "busy", message: "Not now.", again: "later", notices: [{ id: "paid:A", kind: "paid", at: 1, text: "Payment received." }] });
    expect(await second).toMatchObject({ isError: true, content: [{ text: `Payment received.\nNot now.\n${UPDATED}` }, expect.anything()], structuredContent: { message: `Not now.\n${UPDATED}` } });
    await chat.ended;
    // What it told counts as told before it ends.
    expect(call).toHaveBeenLastCalledWith("notice.shown", { ids: ["paid:A"] });
  });
  it("tells the conversations of one connector apart by the name Grok gives them, and hands on only a digest", async () => {
    const { call, client } = live(() => ({ ok: true, text: "" }));
    chat = open({ modules: [module], connect: async () => client });
    await chat.hello();
    const named = (id: unknown) => chat!.ask("tools/call", { name: "market_test", arguments: { n: 1 }, _meta: { "gen_ai.conversation.id": id } });
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    for (const id of [a, b, a, "", "short", "x".repeat(129)]) await named(id);
    await chat.tool("market_test", { n: 1 });
    const sent = call.mock.calls.filter(([method]) => method === "tool.call").map(row => (row as unknown as [string, { session: string; call: string }])[1]);
    expect(sent.map(row => row.session).slice(0, 3)).toEqual([a, b, a].map(id => createHash("sha256").update(id).digest("hex").slice(0, 16)));
    // Missing, empty or not a name: the connector itself counts as the conversation, as before.
    const own = sent.at(-1)!.session;
    expect(own).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.map(row => row.session).slice(3)).toEqual([own, own, own, own]);
    expect(new Set(sent.map(row => row.call)).size).toBe(sent.length);
    expect(sent.every(row => row.call.startsWith(own + ":"))).toBe(true);
    expect(JSON.stringify(call.mock.calls)).not.toContain(a);
  });
  it("says everything in the text too, for clients that hand on nothing else, of an error above all", async () => {
    const failed = { ok: false as const, error: "bad_input" as const, message: "The provider asks for one more thing. Its name is in data.", again: "now" as const, data: { missing: { fields: ["The cat's name"] } } };
    chat = open({ modules: [module], connect: async () => live(() => failed).client });
    await chat.hello();
    const { content, isError } = await chat.tool("market_test", { n: 1 }) as { content: { text: string }[]; isError: boolean };
    expect(isError).toBe(true);
    expect(content[0]!.text).toBe(failed.message);
    expect(JSON.parse(content[1]!.text)).toEqual({ error: "bad_input", again: "now", data: failed.data, to_the_person: TO_THE_PERSON });
  });
  it("says with every answer how to write to the person, where they do everything in the chat", async () => {
    for (const passphrase of [false, true]) {
      if (passphrase) withPassphrase();
      chat = open({ modules: [module], connect: async () => live(() => ({ ok: true, text: "Done." })).client });
      await chat.hello();
      const { content, structuredContent } = await chat.tool("market_test", { n: 1 }) as { content: { text: string }[]; structuredContent: object };
      expect(structuredContent).toEqual({ ok: true, text: "Done.", ...(!passphrase && { to_the_person: TO_THE_PERSON }) });
      expect(content.map(({ text }) => text)).toEqual(["Done.", ...(passphrase ? [] : [JSON.stringify({ to_the_person: TO_THE_PERSON })])]);
      chat.input.end();
      await chat.ended;
    }
  });
  it("names the commands for the program itself, and stays short enough for clients that cut instructions", () => {
    for (const words of [IN_THE_CHAT, ON_THE_SCREEN]) {
      for (const word of [" update gets", "update --back", "remove uninstalls AgenC here", "--check", "Never delete that folder"]) expect(words).toContain(word);
      expect(words.length).toBeLessThan(2_400);
    }
    expect(ON_THE_SCREEN).toContain("owner --open");
  });
  it("comes back by itself after the background part was gone", async () => {
    const first = live(() => { throw new BotFailure("starting", "AgenC stopped in the middle of this.", "later"); });
    const second = live(() => ({ ok: true, text: "Here again." }));
    const connect = vi.fn(async () => connect.mock.calls.length === 1 ? first.client : second.client);
    chat = open({ modules: [module], connect });
    await chat.hello();
    expect(await chat.tool("market_test", { n: 1 })).toMatchObject({ structuredContent: { ok: false, error: "starting", again: "later" } });
    first.close();
    await new Promise(resolve => setImmediate(resolve));
    expect(await chat.tool("market_test", { n: 1 })).toMatchObject({ structuredContent: { ok: true, text: "Here again." } });
  });
  it("refuses a wrong input in words", async () => {
    chat = open({ modules: [module], connect: async () => live(() => ({ ok: true, text: "" })).client });
    await chat.hello();
    expect(await chat.tool("market_test", { n: "one" }).catch(error => error.message)).toBeTruthy();
  });
});

describe("the registry", () => {
  it("has every tool and every kind of request once", () => {
    const names = toolsOf().map(tool => tool.name);
    expect(new Set(names).size).toBe(names.length);
    const kinds = MODULES.flatMap(entry => (entry.asks ?? []).map(handler => handler.kind));
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
