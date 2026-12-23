import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { pickListing, publicConnector } from "./grokPublic.js";

afterEach(() => vi.unstubAllGlobals());

const row = { verified: true, reward_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  deadline_utc: "2026-12-28T17:06:59.000Z" };
const jobs = [
  { ...row, pda: "Bn1JDz58dLwURJHgC3oM2Si1UpvmGNJzobAtHDc5F2Y2",
    title: "Show exact times for recent Market activity", reward_base_units: "2000000" },
  { ...row, pda: "CN4Cu6tkLt9R9tXcLtvVYuz8vunoQQnHRfird5CkK6R4",
    title: "Copy verified delivery text in one click", reward_base_units: "3000000" },
];
const page = { ok: true, tasks: jobs } as unknown as Parameters<typeof pickListing>[1];
const selection = { action: "accept", content: { listing: "3 USDC · Delivery text" } };
async function run(caps: unknown, answer: unknown, cancel = false) {
  const control = new AbortController();
  const handler = vi.fn(async () => {
    if (cancel) control.abort();
    return answer;
  });
  const server = { getClientCapabilities: () => ({ elicitation: caps }), elicitInput: handler, request: handler };
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-21T18:00:00Z"));
  try {
    const result = await pickListing({ server } as unknown as McpServer, page, control.signal);
    return { data: result.structuredContent, text: result.content[0]?.text, handler };
  } finally { time.mockRestore(); }
}

it.each([{ form: {} }, {}])("returns one actual listing without action data for a supported form %j", async caps => {
  const { data, handler } = await run(caps, selection);
  expect(data).toEqual({ ok: true, nativePicker: "selected", tasks: [jobs[1]] });
  expect(handler).toHaveBeenCalledOnce();
  const request = JSON.stringify(handler.mock.calls[0]);
  expect(request).toContain("2 USDC · Activity");
  expect(request).not.toMatch(/default|Approve|claim|[a-zA-Z0-9]{32,}/);
});

it.each(["decline", "cancel"])("does not attribute a client %s to the user", async action => {
  const { data, text } = await run({ form: {} }, { action, content: selection.content });
  expect(data).toEqual({ ok: false, nativePicker: "unanswered" });
  expect(text).toContain("No choice received");
  expect(text).not.toMatch(/declin|cancel|denied/i);
});

it("never falls through from a missing form, closure or denial to a selection", async () => {
  for (const caps of [undefined, { url: {} }]) {
    const { data, handler } = await run(caps, selection);
    expect(data).toEqual({ ok: false, nativePicker: "unsupported" });
    expect(handler).not.toHaveBeenCalled();
  }
  for (const answer of [{ action: "cancel" }, { action: "decline" }, { action: "accept" },
    { action: "accept", content: { listing: "Approve" } },
    { action: "accept", content: { ...selection.content, approve: true } }]) {
    expect((await run({ form: {} }, answer)).data).toMatchObject({ ok: false });
  }
  expect((await run({ form: {} }, selection, true)).data).toEqual({ ok: false, nativePicker: "expired" });
});

it("says why a public read failed, not that the filters are wrong", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
  const { server } = publicConnector(() => { throw new Error("No catalog here."); }, "1.0.0", false);
  const [near, far] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(far), client.connect(near)]);
  const said = async (name: string, args = {}) => {
    const answer = await client.callTool({ name, arguments: args });
    expect(answer).toMatchObject({ isError: true, structuredContent: { ok: false } });
    return (answer.content as { text: string }[])[0]!.text;
  };
  try {
    expect(await said("market_open_tasks")).toBe("Could not read the open task list from agenc.ag. Try again later.");
    expect(await said("market_open_tasks", { cursor: "00000000-0000-4000-8000-000000000000" })).toBe("That task cursor has expired. Start the search again on page 1.");
    expect(await said("market_find")).toBe("Could not verify the services page. Check the filters and try again.");
  } finally { await client.close(); }
});
