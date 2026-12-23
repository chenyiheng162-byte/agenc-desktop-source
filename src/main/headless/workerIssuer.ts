/** Trusted host only. This module is never imported into the model-facing server. */
import { outputAgreementFromSpec, requiredDeliveryFiles } from "../../vendor/agenc-wallet/job-exchange.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { workerCapabilities, workerScope, workerTTL, type WorkerScope } from "./workerScope.js";

type Session = {
  network: "sandbox" | "mainnet";
  agentId: string;
  expiresAt: number;
  scope: WorkerScope;
  signal: AbortSignal;
};

/** Caller must already have an authenticated owner connection and independent
 * authorization to propose this task. This does not start Earns or fund an agent.
 * It returns only the public part of a grant. The wallet host provides the agent
 * connection separately through the existing private pipe. */
export async function issueWorkerScope(owner: WalletClient, session: Session) {
  const { agentId, network, expiresAt, signal } = session;
  const scope = workerScope.parse(session.scope);
  const blocked = (code: string): never => {
    throw Object.assign(new Error("Worker authorization is unavailable for this task."), { code });
  };
  const check = () => {
    const remaining = expiresAt - Date.now();
    if (signal.aborted || !Number.isSafeInteger(expiresAt) || remaining <= 0 || remaining > workerTTL) blocked("WORK_LEASE");
  };
  check();
  if (owner.role !== "owner" || !agentId || !["mainnet", "sandbox"].includes(network)) blocked("WORK_CONNECTION");
  const status = await owner.call("overview", { scopedWork: true }, { signal });
  check();
  const seller = status.agents.find(a => a.id === agentId);
  if (status.network !== network || status.offline) blocked("WORK_NETWORK");
  if (!seller?.earn.enabled || seller.earn.switchPending || !seller.earn.chooseOpenJobs) return blocked("WORK_SELLER");
  if (!seller.balanceKnown) blocked("WORK_BALANCE");
  if (!["working", "watching"].includes(seller.earn.state)) blocked("WORK_STATE");
  if (!workerCapabilities.every(c => status.capabilities.includes(c))) blocked("WORK_VERSION");
  const page = await owner.call("work.list", { agentId, task: scope.task, scopedWork: true }, { signal });
  check();
  if (page.roomFailure || (page.eligibility && page.eligibility.task !== scope.task)) blocked("WORK_ROOM");
  if (scope.action === "claim") {
    if (page.eligibility && page.eligibility.code !== "available") {
      const code = page.eligibility.code;
      blocked(["missing", "closed", "expired", "occupied", "bid_only", "capability", "reputation", "registration",
        "held", "funds", "policy", "unavailable", "released", "room"].includes(code)
        ? "WORK_" + code.toUpperCase() : "WORK_INELIGIBLE");
    }
    const selected = page.jobs.filter(j => j.task === scope.task);
    const job = selected[0];
    if (page.held || selected.length !== 1 || !job) return blocked("WORK_CLAIM");
    // Older wallets cannot attest to requirements. Require the affirmative
    // null result for a live offline worker before issuing any claim grant.
    if (job.offlineBlocker || (network === "mainnet" && job.offlineBlocker !== null)) blocked("WORK_ROOM");
    // This connection proposes plain text. Never take a deposit for a job
    // that requires a file, a private handoff, or a room-only completion.
    const agreement = outputAgreementFromSpec({ acceptance: job.criteria });
    if (!agreement || requiredDeliveryFiles(agreement) || job.direct || job.contest ||
        job.criteria.some(line => line.startsWith("Private input handoff v1: "))) blocked("WORK_OUTPUTS");
  } else {
    // A held job is no longer available to claim. canSubmit describes an
    // existing room result, not the ability to propose new text for review.
    if (page.eligibility?.code !== "held" || page.held?.task !== scope.task ||
        !page.held.claimId || page.held.cleanup) blocked("WORK_HELD");
  }
  // Reconnects must inspect unresolved proposals first, never replace them.
  const pending = await owner.call("work.pending", { scopedWork: true }, { signal });
  check();
  if (pending.some(p => p.agentId === agentId && p.job.task === scope.task)) blocked("WORK_PENDING");
  return { access: "work" as const, network, agentId, expiresAt, capabilities: [...workerCapabilities],
    scope: scope.action === "claim" ? scope : { ...scope, claimId: page.held!.claimId! } };
}
