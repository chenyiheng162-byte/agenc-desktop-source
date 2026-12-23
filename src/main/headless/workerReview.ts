/** Owner process only. No MCP handlers or signing keys belong here. */
import { createHash, type KeyObject } from "node:crypto";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { prepareDecision, type OwnerDecision } from "./ownerReview.js";
import type { issueWorkerScope } from "./workerIssuer.js";

type Grant = Awaited<ReturnType<typeof issueWorkerScope>>;
export type WorkReview = OwnerDecision<{ approved: boolean }>;

function refuse(): never {
  throw new Error("Review the current worker quote through the owner connection.");
}

/**
 * The verifier key must come from the owner's authenticated enrollment, never
 * from the agent, its message, or the returned signature. The owner application
 * must display the parsed statement and authorize those exact bytes once.
 * This does not establish enrollment, deliver prompts, or accept a chat reply.
 */
export async function prepareWorkReview(owner: WalletClient, grant: Grant, verifier: KeyObject,
  signal: AbortSignal, delivery?: string): Promise<WorkReview> {
  const { network, agentId, expiresAt, scope } = structuredClone(grant);
  if (owner.role !== "owner" || (network !== "mainnet" && network !== "sandbox")) refuse();
  if (scope.action === "submit") {
    if (!delivery || Buffer.from(delivery).toString() !== delivery ||
        createHash("sha256").update(delivery).digest("hex") !== scope.textHash) refuse();
  } else if (delivery !== undefined) refuse();

  function current(expiry: number) {
    if (signal.aborted || !Number.isSafeInteger(expiry) || expiry <= Date.now()) refuse();
  }

  async function pending() {
    current(expiresAt);
    const status = await owner.call("overview", { scopedWork: true }, { signal });
    const sellers = status.agents.filter(s => s.id === agentId);
    const seller = sellers[0];
    if (status.offline !== false || status.network !== network || !status.main.address || sellers.length !== 1 ||
        !seller?.address || !seller.balanceKnown || !seller.earn.enabled ||
        seller.earn.switchPending || !seller.earn.chooseOpenJobs) refuse();
    current(expiresAt);
    const matches = (await owner.call("work.pending", { scopedWork: true }, { signal }))
      .filter(p => p.agentId === agentId && p.job.task === scope.task);
    current(expiresAt);
    const quote = matches[0];
    if (matches.length !== 1 || !quote?.id || quote.action !== scope.action || quote.job.cleanup ||
        (scope.action === "submit" && (scope.claimId !== quote.job.claimId || scope.textHash !== quote.job.resultHash ||
          !quote.job.proposal))) refuse();
    current(quote.expiresAt);
    return {
      network, main: status.main.address, agentId, worker: seller.address,
      expiresAt: Math.min(expiresAt, quote.expiresAt), scope, quote,
      ...(delivery !== undefined && { delivery }),
    };
  }
  return prepareDecision("worker", verifier, signal, pending,
    ({ quote }, approve) => owner.call("work.decide", { id: quote.id, approve }, { signal }));
}
