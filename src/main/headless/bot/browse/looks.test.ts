/** An order goes to the background part with what market_find showed of its service in the same conversation. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import type { LiveClient } from "../background/ensure.js";
import { serveConnector } from "../connector.js";
import { botPaths } from "../paths.js";
import { MODULES } from "../registry.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
let price = 100;
vi.mock("../programs.js", () => ({ serviceFile: () => "service.mjs" }));
vi.mock("../../../market/marketFind.js", async original => ({ ...await original<object>(), createPublicCatalogClient: () => ({ close() {},
  search: async () => ({ total: 1, networkFee: usd(1), services: [{ listing: LISTING, name: "Haiku Writer", summary: "A poem.", description: "A poem.", category: "writing", tags: [], inputs: [],
    outputs: [], terms: [], details: "ready", specHashHex: "a".repeat(64), listingVersion: "1", price: usd(price), rating: null, ratingCount: 0, jobsDone: 0, paid: usd(0), buyers: 0, record: "ready",
    provider: "FakeProviderA1111111111111111111111111111111", offeredBy: null, deliverySecs: 600 } as unknown as ServiceView] }) }) }));

let end = async () => {};
afterEach(async () => { await end(); price = 100; });

/** The connector with chats on one end and a stand-in for the background part on the other. */
async function open() {
  const dir = mkdtempSync(join(tmpdir(), "bot-looks-")), input = new PassThrough(), output = new PassThrough();
  const call = vi.fn(async (_method: string, _params: object) => ({ ok: true, text: "" }));
  const ended = serveConnector({ paths: botPaths(join(dir, "home")), version: "1", modules: MODULES, input, output,
    connect: async () => ({ call, close() {}, closed: new Promise(() => {}) }) as unknown as LiveClient });
  end = async () => { input.end(); await ended; rmSync(dir, { recursive: true, force: true }); };
  const waiting = new Map<number, (message: { result: unknown }) => void>();
  createInterface({ input: output }).on("line", line => { const message = JSON.parse(line); waiting.get(message.id)?.(message); });
  let id = 0;
  const ask = (method: string, params: object) => new Promise<any>(resolve => {
    waiting.set(++id, message => resolve(message.result));
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chat", version: "1" } });
  const tool = (name: string, args: object, conversation: string) => ask("tools/call", { name, arguments: args, _meta: { "gen_ai.conversation.id": conversation.repeat(16) } });
  const order = async (conversation: string, service = LISTING, action = "hire") => {
    await tool("market_buy", { action, service, request: "A haiku." }, conversation);
    return call.mock.calls.filter(([method]) => method === "tool.call").at(-1)![1] as { seen?: unknown };
  };
  return { find: async (conversation: string) => expect((await tool("market_find", {}, conversation)).structuredContent).toMatchObject({ ok: true }), order };
}

it("hands on the last look of the same conversation, and nothing of another one or of another service", async () => {
  const { find, order } = await open();
  await find("a");
  expect((await order("a")).seen).toEqual({ price: usd(100).lamports, specHash: "a".repeat(64), deliverySecs: 600 });
  expect(await order("b")).not.toHaveProperty("seen");
  expect(await order("a", "OtherListing11111111111111111111111111111111")).not.toHaveProperty("seen");
  price = 900;
  expect((await order("a")).seen).toMatchObject({ price: usd(100).lamports });
  await find("a");
  expect((await order("a")).seen).toMatchObject({ price: usd(900).lamports });
});
