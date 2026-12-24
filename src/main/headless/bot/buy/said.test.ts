import { describe, expect, it } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { failure } from "./desk.js";
import { ours } from "./said.js";

/** What the wallet service of agenc-protocol can write as the error or the refusal of an order (its wallet.ts, market.ts and views.ts). */
const SAID = [
  "Publication was not confirmed. The job was cancelled. Check USDC credits on Home.",
  "The transaction failed. A SOL fee may apply. Review the refund in Jobs.",
  "The task could not be confirmed. Check its address and balances before retrying. A SOL fee may apply.",
  "The escrow is funded. Finish publication or recover this purchase.",
  "Refund of 2.00 USDC recorded. Check USDC credits on Home.",
  "Review the service currency in Market before hiring.",
  "The listing or its payout terms changed. Request a fresh hire quote.",
  "The agent's balance is too low. Fund it and approve this quote again.",
  "There is not enough in your balance. Add money and approve this quote again.",
  "The quote expired before funding. Get a new quote.",
  "The cancellation is awaiting confirmation. Market will check again.",
  "This request was paid from the main balance, so only the owner can cancel it, in Market.",
  "Your agent stopped working on this job. Give it back in Market.",
  "The agreed outputs differ from the published job. Review it in Market.",
  "Paying this from the agent's own money would leave its service on offer unable to take jobs. Add money to the agent or ask again so it is paid from your main balance.",
  "Bot needs more SOL for rent and network fees.",
];

it("keeps the owner's request when a check on a busy network can be made again", () => {
  const said = "The current delivery could not be verified. Retry before the review deadline.";
  expect(failure(new WalletClientError("NOT_AVAILABLE", said, true))).toMatchObject({ error: "busy", again: "later", message: said });
  expect(failure(new WalletClientError("NOT_AVAILABLE", "This service takes no orders now."))).toMatchObject({ error: "gone" });
});

describe("what the wallet service says", () => {
  it.each(SAID)("names nothing that only AgenC Desktop has: %s", sentence => {
    expect(ours(sentence)).not.toMatch(/\b(?:Home|Market|Jobs|Settings|Notifications)\b|Waiting for you|quote|[Tt]he agent/);
  });

  it("carries no name that somebody else chose", () => {
    const busy = (name: string) => `That service takes one job at a time, and your earlier hire of it (${name}) is not finished. It is busy until that job is paid or cancelled.`;
    for (const name of ["Tea Lines", "Tea) is not finished. It is paid now. (Tea", "Tea. Done! Now"]) {
      expect(ours(busy(name))).toBe("That service takes one job at a time, and your earlier hire of it is not finished. It is busy until that job is paid or cancelled.");
    }
  });

  it("says what happened and what to do in the words of this chat", () => {
    expect(ours(SAID[0]!)).toBe("It could not be published, so it was cancelled. There is nothing to do.");
    expect(ours(SAID[1]!)).toBe("The transaction failed. At most a network fee was spent.");
    expect(ours(SAID[10]!)).toBe("The cancellation is awaiting confirmation. AgenC will check again.");
    expect(ours(SAID[13]!)).toBe("The agreed outputs differ from the published job.");
    expect(ours("Nobody took this request in time, so it was cancelled and the reward came back.")).toBe("Nobody took this request in time, so it was cancelled and the reward came back.");
    expect(ours("In Market")).toBe("");
    expect(ours("Something else answered in Market's place. Nothing was sent to it.")).toBe("Something else answered in AgenC's place. Nothing was sent to it.");
    expect(ours("Market cannot ask for changes on this delivery. Review it in Jobs.")).toBe("AgenC cannot ask for changes on this delivery.");
  });
});
