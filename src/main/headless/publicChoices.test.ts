/** The two listings the public connector offers to pick from in the chat. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { listOpenTasks } from "../market/marketOpenTasks.js";
import { pickListing, publicConnector } from "./grokPublic.js";

afterEach(() => vi.unstubAllGlobals());

const row = { status: "open", verified: true, rewardMint: USDC_MINT, deadlineUnix: 4_070_952_000, minReputation: 0,
  requiredCapabilities: "0", actionability: { claimablePublicly: true } };
const items = [
  { ...row, pda: "Bn1JDz58dLwURJHgC3oM2Si1UpvmGNJzobAtHDc5F2Y2", title: "Show exact times for recent Market activity", rewardLamports: "2000000" },
  { ...row, pda: "CN4Cu6tkLt9R9tXcLtvVYuz8vunoQQnHRfird5CkK6R4", title: "Copy verified delivery text in one click", rewardLamports: "3000000" },
];
const read = async () => new Response(JSON.stringify({ page: 1, pageSize: 20, total: items.length, items }), { headers: { "content-type": "application/json" } });

it("hands the chat one short label for each of the first two jobs", async () => {
  vi.stubGlobal("fetch", read);
  const { server } = publicConnector(() => { throw new Error("No catalog here."); }, "1.0.0", false);
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(far), client.connect(near)]);
  try {
    expect((await client.callTool({ name: "market_open_tasks", arguments: {} })).structuredContent).toMatchObject({ ok: true,
      detailChoices: [{ row: 1, label: "2 USDC · Activity" }, { row: 2, label: "3 USDC · Delivery text" }] });
  } finally { await client.close(); }
});

it("does not use a choice that came after its time", async () => {
  const page = await listOpenTasks("mainnet", null, {}, { fetch: read });
  const asked = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(asked);
  const server = { getClientCapabilities: () => ({ elicitation: { form: {} } }), elicitInput: async () => {
    clock.mockReturnValue(asked + 120_000);
    return { action: "accept", content: { listing: "3 USDC · Delivery text" } };
  } };
  const answer = await pickListing({ server } as unknown as McpServer, page, new AbortController().signal);
  expect(answer.structuredContent).toEqual({ ok: false, nativePicker: "expired" });
});
