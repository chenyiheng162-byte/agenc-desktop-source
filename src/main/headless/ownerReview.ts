/** Private owner connection only. Never expose a verifier or a signing tool to the bot. */
import { randomUUID, verify, type KeyObject } from "node:crypto";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { Money } from "../../vendor/agenc-wallet/types.js";

export interface OwnerDecision<R> {
  statement: string;
  declineStatement: string;
  complete: (receipt: Uint8Array) => Promise<R>;
  decline: (receipt: Uint8Array) => Promise<R>;
}

function refuse(): never {
  throw new Error("Review the current quote through the owner connection.");
}

/** Re-read the wallet before dispatch. A lost response requires reconciliation. */
export async function prepareDecision<T extends { expiresAt: number }, R>(
  kind: "hire" | "worker", verifier: KeyObject, signal: AbortSignal,
  pending: () => Promise<T>, apply: (row: T, approve: boolean) => Promise<R>,
): Promise<OwnerDecision<R>> {
  if (signal.aborted || verifier.type !== "public" || verifier.asymmetricKeyType !== "ed25519") refuse();
  const first = await pending();
  const expiry = first.expiresAt;
  function current() {
    if (signal.aborted || !Number.isSafeInteger(expiry) || expiry <= Date.now()) refuse();
  }
  current();
  const challenge = randomUUID();
  const statementFor = (row: T, approve: boolean) => JSON.stringify({
    ...row, purpose: "agenc." + kind + (approve ? ".approve.v1" : ".decline.v1"), challenge,
  });
  const statement = statementFor(first, true);
  const declineStatement = statementFor(first, false);
  let used = false;
  async function decide(receipt: Uint8Array, approve: boolean) {
    if (used) refuse();
    used = true;
    current();
    const expected = approve ? statement : declineStatement;
    if (!(receipt instanceof Uint8Array) || receipt.byteLength !== 64 ||
        !verify(null, Buffer.from(expected), verifier, receipt)) refuse();
    const latest = await pending();
    if (statementFor(latest, approve) !== expected) refuse();
    current();
    return apply(latest, approve);
  }
  return {
    statement, declineStatement,
    complete: receipt => decide(receipt, true),
    decline: receipt => decide(receipt, false),
  };
}

interface HireBinding {
  network: "mainnet" | "sandbox";
  main: string;
  agentId: string;
  buyer: string;
  provider: string;
  listing: string;
  approvalId: string;
  jobId: string;
}

function sameAmount(a: Money, b: Money) {
  // The job's fiat estimate can change while the quote's rate is fixed.
  return (a.mint ?? null) === (b.mint ?? null) && a.lamports === b.lamports &&
    (a.decimals ?? 9) === (b.decimals ?? 9) && (a.units ?? a.lamports) === (b.units ?? b.lamports);
}

/** The binding and verifier come from the trusted owner host. Only a pending
 * direct hire is eligible here. This neither creates a quote nor pays a delivery. */
export async function prepareHireReview(owner: WalletClient, binding: HireBinding, verifier: KeyObject, signal: AbortSignal) {
  const { network, main, agentId, buyer, provider, listing, approvalId, jobId } = structuredClone(binding);
  if (owner.role !== "owner" || (network !== "mainnet" && network !== "sandbox") ||
      ![main, agentId, buyer, provider, listing, approvalId, jobId].every(v => typeof v === "string" && v.trim()) ||
      provider === buyer || provider === main) refuse();
  return prepareDecision("hire", verifier, signal, async () => {
    const status = await owner.call("overview", {}, { signal });
    const agents = status.agents.filter(a => a.id === agentId);
    if (signal.aborted || status.offline !== false || status.network !== network || status.main.address !== main ||
        !status.main.balanceKnown || agents.length !== 1 || agents[0]?.address !== buyer || !agents[0].balanceKnown ||
        !status.capabilities.includes("job-terms") || !status.capabilities.includes("job-spend-quotes")) refuse();
    const { status: state, approval: quote, job } = await owner.call("approvals.outcome", { approvalId }, { signal });
    if (state !== "pending" || !quote || quote.id !== approvalId || quote.kind !== "hire" ||
        quote.jobId !== jobId || quote.agentId !== agentId || !quote.request || !quote.terms?.hire ||
        !quote.total || !quote.networkFees || !quote.fromMain || !quote.refundableDeposit ||
        !quote.service || quote.service.details !== "ready" || quote.service.provider !== provider ||
        quote.service.listing !== listing || !quote.service.listingVersion ||
        quote.service.listingVersion !== quote.terms.hire.listingVersion ||
        !sameAmount(quote.price, quote.service.price) || !sameAmount(quote.price, quote.terms.hire.price) ||
        job.role !== "buying" || job.kind !== "hire" || job.status !== "needs_approval" ||
        job.id !== jobId || job.agentId !== agentId || job.listing !== listing || job.provider !== provider ||
        job.request !== quote.request || !sameAmount(quote.price, job.price) ||
        JSON.stringify(job.terms) !== JSON.stringify(quote.terms) ||
        JSON.stringify(job.acceptance) !== JSON.stringify(quote.acceptance)) refuse();
    return { network, main, agentId, buyer, provider, listing, expiresAt: quote.expiresAt, quote };
  }, (_, approve) => owner.call("approvals.decide", { approvalId, approve }, { signal }));
}
