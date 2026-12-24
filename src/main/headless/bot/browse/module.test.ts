import { afterEach, expect, it, vi } from "vitest";
import type { ToolCall } from "../contract.js";
import { decideInChat } from "../words.js";
import { browse } from "./module.js";

afterEach(() => { vi.unstubAllGlobals(); decideInChat(false); });

it("says of a job whether this bot can take it, and not what the marketplace asks of a worker", async () => {
  const item = (pda: string, title: string, minReputation: number, requiredCapabilities: string) => ({ pda: pda.repeat(32), status: "open", title, verified: true, rewardLamports: "200000001", deadlineUnix: 2_000_000_000,
    requiredCapabilities, minReputation, rewardMint: null, privateTask: false, providerAgent: null, actionability: { claimablePublicly: true } });
  const items = [item("A", "Name one bird", 3_000, "1"), item("B", "Judge a dispute", 9_000, "1"), item("C", "Run a sensor", 0, "17")];
  vi.stubGlobal("fetch", async () => Response.json({ page: 1, pageSize: 3, total: 3, items }));
  const jobs = browse.tools.find(tool => tool.name === "market_open_tasks")!;
  const said = await jobs.local!({} as never, { session: "chat", call: "1", signal: new AbortController().signal } as ToolCall);
  if (!said.ok) throw new Error(said.message);
  expect(said.data!.jobs).toEqual([
    expect.objectContaining({ task: "A".repeat(32), title: "Name one bird", bot_can_take: true }),
    expect.objectContaining({ task: "B".repeat(32), bot_can_take: false, why_not: "The buyer wants a worker with more reputation." }),
    expect.objectContaining({ task: "C".repeat(32), bot_can_take: false, why_not: "The buyer wants a kind of worker this bot is not." })]);
  for (const row of said.data!.jobs as object[]) for (const word of ["pda", "min_reputation", "required_capabilities", "known_capabilities", "verified"]) expect(row).not.toHaveProperty(word);
  expect(said.text).toContain('\nThis bot cannot take "Judge a dispute". The buyer wants a worker with more reputation.\nThis bot cannot take "Run a sensor". The buyer wants a kind of worker this bot is not.');
  expect(said.text).not.toMatch(/reputation of|3,?000|compute|verified/i);
});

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
