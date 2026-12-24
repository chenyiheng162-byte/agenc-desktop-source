import { expect, it } from "vitest";
import { BotFailure, type BotClient } from "../contract.js";
import { Talk } from "./talk.js";

/** A background part that answers after `ms` of its own clock, for a caller that waits that long. */
function slow(ms: number) {
  const asked: { method: string; timeoutMs: number }[] = [];
  const client = { close() {}, async call(method: string, _params: object, { timeoutMs = 60_000 } = {}) {
    asked.push({ method, timeoutMs });
    if (timeoutMs < ms) throw new BotFailure("unknown_outcome", "Stopped waiting for the answer. Ask for the status before trying again.", "later");
    return { quote: null };
  } } as unknown as BotClient;
  return { asked, talk: new Talk(async () => client, 1_000) };
}

it("waits for exact figures as long as they take, and asks for them once", async () => {
  // 27 reads at 1.5 a second, with a second flow beside them.
  for (const [method, params] of [["asks.quote", { id: "ask-1" }], ["owner.read", { method: "wallet.transferQuote", params: {} }]] as const) {
    const { asked, talk } = slow(35_000);
    await expect(talk.ask(method as "asks.quote", params as { id: string })).resolves.toEqual({ quote: null });
    expect(asked).toHaveLength(1);
  }
});

it("finds out anew whether anybody is there after a connection that failed", async () => {
  let there = false;
  const { talk: good } = slow(0);
  const talk = new Talk(async () => {
    if (!there) throw new BotFailure("failed", "AgenC cannot start now. The disk is full.", "later");
    return { close() {}, call: (method: "status", params: Record<string, never>) => good.ask(method, params) } as unknown as BotClient;
  }, 1_000);
  await expect(talk.ask("status", {})).rejects.toThrow("The disk is full.");
  there = true;
  await expect(talk.ask("status", {})).resolves.toEqual({ quote: null });
});

it("does not wait that long for anything else", async () => {
  const { asked, talk } = slow(35_000);
  await expect(talk.ask("status", {})).rejects.toThrow("Stopped waiting");
  expect(asked[0]!.timeoutMs).toBe(20_000);
});
