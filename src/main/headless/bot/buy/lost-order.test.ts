/** What the chat hears when the wallet's last word about an order is that it never got there. No wallet and no chain, only the desk. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { BotContext } from "../contract.js";
import { Desk } from "./desk.js";
import type { Order } from "./orders.js";

it("says without being asked, and once, that an order never reached the marketplace", () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-lost-order-")), said: string[] = [], now = 1_800_000_000_000;
  try {
    const desk = new Desk({
      paths: { asks: join(folder, "asks.json") }, agentId: "agent_1", now: () => now, signal: new AbortController().signal, log: () => {},
      events: { add: () => {} }, notices: { add: ({ text }: { text: string }) => { said.push(text); } }, asks: { find: () => undefined, list: () => [], open: () => ({}), close: () => {} },
    } as unknown as BotContext);
    desk.book.save({ id: "order-1", operation: "one", state: "sending", since: now, step: 0, by: "chat", tries: [{ key: "k", deadline: 0, at: now, job: "job_1" }],
      wish: { kind: "post", title: "Haiku", brief: "Haiku", price: { asset: "USDC", units: "1000000" }, reviewSecs: 86_400, files: [] } } as unknown as Order);
    const lost = { id: "job_1", status: "failed", autoApproveAt: null, terms: null, error: "The task could not be confirmed." } as unknown as JobView;
    desk.see(desk.order("order-1"), lost);
    desk.see(desk.order("order-1"), lost);
    expect(desk.order("order-1").state).toBe("failed");
    expect(said).toEqual(['"Haiku" was not placed. It never reached the marketplace. At most a network fee was spent. Order it again if it is still wanted.']);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
