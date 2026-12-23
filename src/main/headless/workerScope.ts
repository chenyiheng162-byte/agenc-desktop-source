/** A seller proposal is neither a trade session nor authority to move funds. */
import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";

const task = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const claim = z.object({ task, action: z.literal("claim") }).strict();
const submit = z.object({ task, action: z.literal("submit"), textHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const workerScope = z.discriminatedUnion("action", [claim, submit]);
export const boundWorkerScope = z.discriminatedUnion("action", [
  claim, submit.extend({ claimId: z.string().min(1).max(180) }),
]);
export type WorkerScope = z.infer<typeof workerScope>;
export const workerTTL = 5 * 60 * 1000;
export const workerCapabilities = ["scoped-work", "chosen-work", "own-delivery-v2"];

/** Kept separate from the buyer catalog. No owner calls or general wallet RPC. */
export function registerWorkerProposal(
  server: McpServer, agent: WalletClient, scope: z.infer<typeof boundWorkerScope>, active: () => boolean,
) {
  const agentId = agent.agentId;
  if (agent.role !== "agent" || !agentId) throw new Error("An agent connection is required.");
  const { task, action } = scope;
  let used = false;
  const reply = (ok: boolean, outcome: string, message: string) => {
    const data = { ok, task, action, outcome, message };
    return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: data, isError: !ok };
  };
  server.registerTool("market_work", {
    description: "Propose one preselected job action for independent review. This never approves the proposal. Do not repeat an uncertain call.",
    inputSchema: z.object({
      task: z.literal(task), action: z.literal(action),
      ...(action === "submit" && { text: z.string().min(1).max(100_000) }),
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async (input, extra) => {
    if (used || !active()) return reply(false, "closed", "Check the previous outcome with the owner.");
    const args = { agentId, task };
    const opts = { signal: extra.signal };
    const text = typeof input.text === "string" ? input.text : "";
    if (scope.action === "submit" && (!text.trim() ||
        Buffer.byteLength(text) > 100_000 || Buffer.from(text).toString() !== text ||
        createHash("sha256").update(text).digest("hex") !== scope.textHash)) {
      return reply(false, "refused", "This delivery differs from the reviewed text.");
    }
    // Consume before any await. A missing reply must be reconciled by the host.
    used = true;
    const unknown = () => reply(false, "unknown", "Check the wallet for a pending action. Do not repeat this request.");
    try {
      if (extra.signal.aborted) return unknown();
      if (scope.action === "submit") {
        const current = await agent.call("work.list", { ...args, scopedWork: true }, opts);
        if (!active() || extra.signal.aborted || current.held?.task !== task || current.held.cleanup ||
            current.held.claimId !== scope.claimId) return reply(false, "refused", "The original claim is unavailable.");
        const saved = await agent.call("work.write", { ...args, text, claimId: scope.claimId }, opts);
        if (!active() || extra.signal.aborted || saved.hash !== scope.textHash) return unknown();
      }
      const quote = await agent.call("work.quote", {
        ...args, action, scopedWork: true, ...(scope.action === "submit" && { expectedResultHash: scope.textHash }),
      }, opts);
      if (!active() || extra.signal.aborted || quote.action !== action || quote.agentId !== agentId ||
          quote.job.task !== task || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= Date.now() ||
          (scope.action === "submit" && (quote.job.resultHash !== scope.textHash || quote.job.claimId !== scope.claimId))) return unknown();
      return reply(true, "waiting", "The wallet needs an independent owner decision.");
    } catch {
      return unknown();
    }
  });
}
