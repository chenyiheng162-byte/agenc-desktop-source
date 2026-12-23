/** The same rules with the wallet service itself, on the practice marketplace: a chat hires at the price it was shown, and at no other one alone. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { eventually, startWorld, worldMissing, type Party, type World } from "../headless/bot/testing/world.js";
import { MarketCallBook } from "./marketCalls.js";
import { registerMarketTools } from "./marketTools.js";

let world: World | undefined;
const closers: Array<() => unknown> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); await world?.close(); world = undefined; }, 40_000);

let calls = 0;
async function chat(buyer: Party, sessionId: string) {
  const server = new McpServer({ name: "agenc-market", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, { agentConnection: async () => ({ client: buyer.agent, agentId: buyer.agentId }), calls: new MarketCallBook(null), callScope: () => "sandbox", oneJobPerKey: () => true }, null, { sessionId });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  return async (name: string, args: Record<string, unknown>) => {
    const { content } = await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": `call_${++calls}` } } as never) as { content: { text: string }[] };
    return JSON.parse(content[0]!.text) as Record<string, any>;
  };
}

describe.skipIf(worldMissing)("a chat's hire", { timeout: 240_000 }, () => {
  it("is paid at the price market_find showed, refused at a raised one, and asked about when nobody looked", async () => {
    world = await startWorld();
    const [buyer, seller] = [await world.party("buyer", { sol: 2 }), await world.party("seller", { sol: 2 })];
    // Up to 10.00 for one order alone. The service costs 0.02 SOL.
    await buyer.owner.call("agents.setPolicy", { agentId: buyer.agentId, policy: { askAboveCents: 1_000, refill: { enabled: false, topUpToCents: 0, perDayCents: 10_000 } } });
    const offer = (sol: number) => seller.offer({ name: "Three boat names", summary: "Three names for your boat.", sol, places: 5 });
    const listing = await offer(0.02), tool = await chat(buyer, "world-chat");
    const find = (sol: string) => eventually(async () => {
      const found = await tool("market_find", { query: listing });
      return found.services?.[0]?.price === sol && found;
    }, `the service at ${sol}`, 60_000);
    const hire = (ask = tool, more = {}) => ask("market_hire", { service: listing, request: `Names for a small blue boat, number ${calls}.`, ...more });
    const spent = async () => (await buyer.owner.call("overview", { fresh: true })).agents.find(row => row.id === buyer.agentId)!.balance.lamports;

    await find("$2.00");
    expect(await hire()).toMatchObject({ ok: true, job: { price: "$2.00", status: expect.not.stringMatching("needs_approval") } });
    const before = await spent();
    expect(await offer(0.05)).toBe(listing);
    await eventually(async () => (await buyer.owner.call("market.find", { query: listing })).services[0]?.price.usdCents === 500, "the new price", 60_000);
    expect(await hire(tool, { max_price_usd: 8 })).toMatchObject({ ok: false, message: expect.stringContaining("costs $5.00 now") });
    // Another chat never looked: the person sees the price of now.
    const other = hire(await chat(buyer, "world-chat-2"));
    const approval = await eventually(async () => (await buyer.owner.call("approvals.list", {})).approvals[0], "the question");
    expect(approval).toMatchObject({ price: { usdCents: 500 }, fromMain: { lamports: "0" } });
    expect(await spent()).toBe(before);
    await buyer.owner.call("approvals.decide", { approvalId: approval.id, approve: false });
    expect(await other).toMatchObject({ ok: false, message: "The user declined this hire. Nothing was spent." });
    await find("$5.00");
    expect(await hire()).toMatchObject({ ok: true, job: { price: "$5.00" } });
  });
});
