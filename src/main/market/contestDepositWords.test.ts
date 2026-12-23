import { expect, it } from "vitest";
import type { WorkerJobView, WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import { workForChat } from "./marketWork.js";
import { workFigures } from "./workFigures.js";

const money = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const job = { task: "Task1", title: "A poem", contest: true, cleanup: false, direct: false, reward: money(500), payout: money(475), deposit: money(150),
  rent: money(30), recordRent: money(0), futureRent: money(40), feeReserve: money(1), networkFee: money(1), deadline: 2_000_000_000, selectionDeadline: 2_000_172_800,
  reviewSeconds: 3600, releaseBy: null, releaseWindow: null, expiresAt: null, worker: "W", buyer: "B", treasury: "T", request: "", criteria: [], brief: "" } as unknown as WorkerJobView;

it("tells a chat when the deposit of a contest entry is lost, an early choice of the buyer included", () => {
  expect(workForChat(job)).toMatchObject({ settlement: expect.stringContaining("Without a delivery it goes to the treasury. The buyer can pick a winner before the deadline.") });
  const card = workFigures({ id: "work_1", action: "claim", job, charge: money(181), flows: [], balances: [], expiresAt: Date.now() + 60_000 } as unknown as WorkerQuote);
  expect(JSON.stringify(card)).toContain("The buyer can pick a winner before the deadline.");
});
