/** Only the trusted host supplies the network, action and time. */
export interface CardOptions {
  network: "sandbox" | "mainnet";
  action?: string;
  now: number;
}
/** Display only. Preserve the original MCP structuredContent separately. */
export function formatMarketCard(tool: string, value: unknown, options: CardOptions): string | null;
/** View-only choices indexed from 1 within this response. Never a grant. */
export function detailChoices(tool: string, value: unknown, now: number): { row: number; label: string }[] | null;
/** For an already-authorized local read of the specified agent. */
export function formatAgentBalance(overview: unknown, agentId: string, options: CardOptions): string | null;
/** For the trusted wallet's WorkerQuote. Never authorizes an operation. */
export function formatWorkerQuote(quote: unknown, options: CardOptions): string | null;
