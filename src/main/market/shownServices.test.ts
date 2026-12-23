/**
 * A chat's hire names the price and the terms its own market_find showed. The stand-in wallet follows the rules of the
 * wallet service: a service that changed since the look is refused, an order that names no price waits for the person.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import type { SeenService } from "../../vendor/agenc-wallet/protocol.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { JobView, Money, ServiceView } from "../../vendor/agenc-wallet/types.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { MarketCallBook } from "./marketCalls.js";
import { registerMarketTools, type MarketToolHost } from "./marketTools.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const usdc = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });

const closers: Array<() => unknown> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** One service on a marketplace whose seller can change it, and the wallet in front of it. */
function marketplace(price: Money = usd(100)) {
  const service = { listing: LISTING, name: "Haiku Writer", summary: "A poem.", description: "A poem.", category: "writing", tags: [], inputs: [], outputs: [],
    terms: [], details: "ready", specHashHex: "a".repeat(64), listingVersion: "1", price, marketFee: null, rating: null, ratingCount: 0, jobsDone: 0, paid: usd(0),
    buyers: 0, record: "ready", provider: "FakeProviderA1111111111111111111111111111111", offeredBy: null, deliverySecs: 600 } as unknown as ServiceView;
  const page = () => ({ services: [structuredClone(service)], total: 1, networkFee: usd(1) });
  const hires: Record<string, unknown>[] = [];
  const call = async (method: string, params: unknown): Promise<unknown> => {
    if (method === "market.find") return page();
    const job = { id: "job_1", role: "buying", kind: "hire", agentId: "agent_1", title: service.name, request: "A haiku.", acceptance: [], price: service.price, status: "waiting",
      statusText: "Waiting for the worker to take it.", createdAt: 1, updatedAt: 1, task: null, listing: LISTING, provider: null, result: null, autoApproveAt: null, autoRefundAt: null } as unknown as JobView;
    if (method === "approvals.wait") return { decided: false, job: { ...job, status: "needs_approval" } };
    if (method === "jobs.callOutcome") return { job, approval: null };
    if (method !== "market.hire") throw new WalletClientError("BAD_REQUEST", `unexpected ${method}`);
    const order = params as { seen?: SeenService; maxPriceCents?: number; expectedPriceLamports?: string };
    hires.push(params as Record<string, unknown>);
    const { seen } = order, units = service.price.units ?? service.price.lamports;
    if (seen && (seen.price !== units || seen.mint !== (service.price.mint ?? undefined) || seen.specHash !== service.specHashHex || seen.deliverySecs !== service.deliverySecs))
      throw new WalletClientError("PRICE_CHANGED", "This service changed.");
    const named = seen !== undefined || order.maxPriceCents !== undefined || order.expectedPriceLamports !== undefined;
    return named ? { job, approval: null } : { job: { ...job, status: "needs_approval" },
      approval: { id: "card", agentId: "agent_1", agentName: "Ada", price: service.price, service, deposits: usd(1), fees: usd(1), fromMain: usd(0) } };
  };
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { agentConnection: async () => ({ client, agentId: "agent_1" }), calls: new MarketCallBook(null), callScope: () => "sandbox" };
  return { service, page, hires, host };
}

let calls = 0;
/** One connection of a chat. */
async function connect(host: MarketToolHost, sessionId?: string, chatSession?: string) {
  const server = new McpServer({ name: "agenc-market", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { ...(sessionId !== undefined && { sessionId }), ...(chatSession !== undefined && { chatSession }) });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  const tool = async (name: string, args: Record<string, unknown>, id = `call_${++calls}`) => {
    const result = await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": id } } as never);
    return JSON.parse((result as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>;
  };
  return { find: () => tool("market_find", {}), hire: (more: Record<string, unknown> = {}, id?: string) => tool("market_hire", { service: LISTING, request: "A haiku.", ...more }, id) };
}

describe("a hire from a chat", () => {
  it.each([["SOL", usd(100), {}], ["USDC", usdc("1000000"), { mint: USDC_MINT }]] as const)("names the %s price, the words and the delivery time market_find showed", async (currency, price, mint) => {
    const market = marketplace(price);
    const chat = await connect(market.host, `names-${currency}`);
    await chat.find();
    expect(await chat.hire(currency === "USDC" ? { currency, price_mint: USDC_MINT, price_units: "1000000", price_decimals: 6 } : {})).toMatchObject({ ok: true, job: { status: "waiting" } });
    expect(market.hires).toMatchObject([{ seen: { price: price.lamports, ...mint, specHash: "a".repeat(64), deliverySecs: 600 } }]);
  });

  it("names what the public search showed on mainnet, which the wallet itself never saw", async () => {
    const market = marketplace();
    const chat = await connect({ ...market.host, callScope: () => "mainnet", publicSearch: async () => market.page() }, "public");
    await chat.find();
    market.service.price = usd(900);
    expect(await chat.hire()).toMatchObject({ ok: false, message: "This service changed." });
    expect(market.hires).toMatchObject([{ seen: { price: usd(100).lamports } }]);
  });

  it.each([
    ["price", (service: ServiceView) => { service.price = usd(900); }],
    ["description", (service: ServiceView) => { service.specHashHex = "b".repeat(64); }],
    ["delivery time", (service: ServiceView) => { service.deliverySecs = 86_400; }],
  ])("is not placed when the %s changed since, with or without a ceiling, until the chat looks again", async (_what, change) => {
    const market = marketplace();
    const chat = await connect(market.host, `changed-${_what}`);
    await chat.find();
    change(market.service);
    for (const more of [{}, { max_price_usd: 20 }]) expect(await chat.hire(more)).toMatchObject({ ok: false, message: "This service changed." });
    await chat.find();
    expect(await chat.hire()).toMatchObject({ ok: true, job: { status: "waiting" } });
  });

  it("waits for the person when this chat never looked the service up, whatever another chat saw", async () => {
    const market = marketplace();
    await (await connect(market.host, "other-chat")).find();
    const chat = await connect(market.host, "this-chat");
    expect(await chat.hire()).toMatchObject({ ok: true, job: { status: "needs_approval" }, message: expect.stringContaining("Asked the user to approve $1.00") });
    expect(market.hires[0]).not.toHaveProperty("seen");
    // The buyer's own ceiling is a price it names.
    expect(await chat.hire({ max_price_usd: 1 })).toMatchObject({ ok: true, job: { status: "waiting" } });
  });

  it("keeps a chat's looks across its connections, and those of a connection without a chat to itself", async () => {
    const market = marketplace();
    await (await connect(market.host, "one-chat")).find();
    await (await connect(market.host, "one-chat")).hire();
    await (await connect(market.host)).find();
    await (await connect(market.host)).hire();
    expect(market.hires.map(order => "seen" in order)).toEqual([true, false]);
  });

  it("keeps an outside chat's looks when its agent is launched again, and apart from another chat's", async () => {
    const market = marketplace();
    await (await connect(market.host, "launch-1", "outside-chat")).find();
    await (await connect(market.host, "launch-2", "outside-chat")).hire();
    await (await connect(market.host, "launch-3", "another-chat")).hire();
    expect(market.hires.map(order => "seen" in order)).toEqual([true, false]);
  });

  it("stays one order when the same call comes again after a newer look", async () => {
    const market = marketplace();
    const chat = await connect(market.host, "again");
    await chat.find();
    expect(await chat.hire({}, "same-call")).toMatchObject({ ok: true });
    market.service.price = usd(900);
    await chat.find();
    expect(await chat.hire({}, "same-call")).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    expect(market.hires).toHaveLength(1);
  });
});
