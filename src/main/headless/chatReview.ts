import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { formatMarketCard } from "./chat-cards/index.mjs";

// A fixed rehearsal can check native form support without a wallet, accounts,
// model-supplied copy, arbitrary URLs, or a code path to a paid operation.
export function registerCardDemo(server: McpServer) {
  server.registerTool("market_card_demo", {
    description: "Practice only. Use approval for a confirmation, or choice when asked to test a two-option form. All amounts are fictional.",
    inputSchema: { view: z.enum(["jobs", "approval", "choice", "holds"]) },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ view }, extra) => {
    const example = { title: "Rewrite a delivery update", reward: "1.00 USDC", after_fees: "0.95 USDC",
      deposit_at_risk: "0.30 USDC", deliver_by: new Date(Date.now() + 86400000).toISOString(), review_seconds: 86400 };
    const options = { network: "sandbox" as const, now: Date.now() };
    const sample = view === "holds"
      ? formatMarketCard("market_balance", { ok: true, held_sol: "0 SOL", held_usdc: "1.00 USDC",
          jobs_holding_money: 1, waiting_for_the_user: 0 }, options)
      : formatMarketCard("market_work", { ok: true, jobs: [example] }, options);
    const message = "Practice only · No money will move.\nHire a copy editor for 1 USDC to rewrite a delivery update within 24 hours?";
    const reply = (text: string, outcome: string) => ({
      content: [{ type: "text" as const, text }],
      structuredContent: { simulation: true, outcome, paid: false },
    });
    if (view !== "approval" && view !== "choice") return reply(sample ?? "Example unavailable.", "example");
    const caps = server.server.getClientCapabilities()?.elicitation;
    if (!caps?.form) return reply(message + "\nThis connection has no native approval form. Nothing was sent.", "unsupported");
    try {
      const result = await server.server.elicitInput({
        mode: "form", message, requestedSchema: view === "choice" ? {
          type: "object", required: ["decision"],
          properties: { decision: { type: "string", title: "Practice decision", enum: ["Approve", "Deny"] } },
        } : { type: "object", properties: {} },
      }, { timeout: 30000, signal: extra.signal });
      if (result.action === "accept" && !extra.signal.aborted) {
        if (view === "choice") {
          if (result.content?.decision === "Deny")
            return reply("Practice hire denied. No job was posted and no money moved.", "decline");
          if (result.content?.decision !== "Approve")
            return reply("No practice decision received. No job was posted and no money moved.", "unavailable");
        }
        return reply("Practice hire approved. No job was posted and no money moved.", "accept");
      }
      return reply("Practice hire skipped. No job was posted and no money moved.",
        result.action === "decline" ? "decline" : "cancel");
    } catch {
      return reply("No practice decision received. No job was posted and no money moved.", "unavailable");
    }
  });
}
