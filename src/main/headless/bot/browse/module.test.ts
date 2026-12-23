import { afterEach, expect, it, vi } from "vitest";
import type { ToolCall } from "../contract.js";
import { decideInChat } from "../words.js";
import { browse } from "./module.js";

afterEach(() => { vi.unstubAllGlobals(); decideInChat(false); });

it("says that a query stands in no title, and that all jobs come without one", async () => {
  const item = { pda: "A".repeat(32), status: "open", title: "Compare tea and coffee for a cafe menu", verified: true, rewardLamports: "200000001", deadlineUnix: 2_000_000_000,
    requiredCapabilities: "1", minReputation: 0, rewardMint: null, privateTask: false, providerAgent: null, actionability: { claimablePublicly: true } };
  vi.stubGlobal("fetch", async () => Response.json({ page: 1, pageSize: 1, total: 1, items: [item] }));
  const jobs = browse.tools.find(tool => tool.name === "market_open_tasks")!;
  const ask = (args: object) => jobs.local!(args as never, { session: "chat", call: JSON.stringify(args), signal: new AbortController().signal } as ToolCall);
  expect(await ask({ query: "te y cafe" })).toMatchObject({ ok: true, data: { jobs: [] },
    text: 'No open job has "te y cafe" in its title. Ask once more without a query: that lists every open job, most of them in English.' });
  expect(await ask({})).toMatchObject({ ok: true, text: expect.stringMatching(/\nAsk about eligibility, deadlines and deposit risk\.$/), data: { jobs: [{ title: item.title }] } });
  // Where the person decides in the chat, the list says what comes next, so that nobody is asked twice.
  decideInChat(true, "BotsWallet");
  expect(await ask({})).toMatchObject({ ok: true, text: expect.stringMatching(/\nWhen the person wants one of these done, call market_work with action take and its task first\. That asks by itself where it needs their word\.$/) });
});
