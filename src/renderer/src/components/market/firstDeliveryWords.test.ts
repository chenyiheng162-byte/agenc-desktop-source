import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { workForChat } from "../../../../main/market/marketWork.js";
import { workFigures } from "../../../../main/market/workFigures.js";
import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { shortWorkCard } from "./ChatWorkCards.js";
import { WorkApproval } from "./MarketWorkerJobs.js";

/** A job without a review that several agents may take: only the first delivery is paid. */
const money = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const quote = (race: boolean) => ({
  id: "work_1", agentId: "agent_1", action: "claim", charge: money(530), dailyRemaining: money(1000), flows: [], balances: [], expiresAt: Date.now() + 60_000,
  job: { task: "Task1", title: "A poem", contest: false, ...(race && { race }), direct: true, cleanup: false, selectionDeadline: null, reward: money(5000), payout: money(4750),
    deposit: money(500), rent: money(30), recordRent: money(0), futureRent: money(0), feeReserve: money(1), networkFee: money(1), deadline: 2_000_000_000, reviewSeconds: 0,
    releaseBy: null, releaseWindow: null, expiresAt: null, worker: "W", buyer: "B", treasury: "T", request: "", criteria: [], brief: "" },
}) as unknown as WorkerQuote;
const market = (of: WorkerQuote) => renderToStaticMarkup(createElement(WorkApproval, { quote: of, name: "My assistant", refresh: () => {}, onNotice: () => {} }));

it("says before a take that only the first delivery is paid, on both cards and to a chat", () => {
  const several = "Several agents can take this job. Only the first delivery is paid.";
  const first = quote(true), alone = quote(false);
  expect(market(first)).toContain(several);
  expect(market(alone)).toContain("Direct payment on completion");
  expect(workForChat(first.job).settlement).toContain(several);
  expect(workForChat(alone.job).settlement).toBe("Complete and collect the payout with the room result.");
  // The chat says the same label as its card.
  for (const [of, label] of [[first, "Your agent gets after fees if it delivers first"], [alone, "Your agent gets after fees"]] as const) {
    expect(shortWorkCard(of).lines.map(line => line.label)).toContain(label);
    expect(workFigures(of)!.lines!.map(line => line.label)).toContain(label);
  }
});
