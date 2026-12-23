/** For tests only: a Solana connection on this computer with nothing on it but what a test puts there. Nothing was ever sent. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const SLOT = 400_000_000, NEVER = "11111111111111111111111111111111";
const at = (value: unknown) => ({ context: { slot: SLOT, apiVersion: "3.0.0" }, value });
const purse = (lamports = 0) => lamports > 0 ? { lamports, owner: NEVER, data: ["", "base64"], executable: false, rentEpoch: 0, space: 0 } : null;
const answersOf = (sol: ReadonlyMap<string, number>): Record<string, (params: readonly unknown[]) => unknown> => ({
  getBalance: ([key]) => at(sol.get(key as string) ?? 0), getAccountInfo: ([key]) => at(purse(sol.get(key as string))),
  getMultipleAccounts: ([keys]) => at((keys as string[]).map(key => purse(sol.get(key)))),
  getProgramAccounts: () => [], getTokenAccountsByOwner: () => at([]), getSignaturesForAddress: () => [], getSignatureStatuses: ([list]) => at((list as unknown[]).map(() => null)),
  getSlot: () => SLOT, getBlockHeight: () => SLOT, getGenesisHash: () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", getTransaction: () => null, getRecentPrioritizationFees: () => [],
  getEpochInfo: () => ({ absoluteSlot: SLOT, blockHeight: SLOT, epoch: 900, slotIndex: 1, slotsInEpoch: 432_000, transactionCount: null }),
  getMinimumBalanceForRentExemption: ([size]) => (Number(size) + 128) * 6_960, getLatestBlockhash: () => at({ blockhash: NEVER, lastValidBlockHeight: SLOT + 150 }),
});

/** `sol`: lamports by address. */
export interface EmptyNetwork { readonly url: string; readonly sol: Map<string, number>; close(): void }
export async function emptyNetwork(): Promise<EmptyNetwork> {
  const sol = new Map<string, number>(), answers = answersOf(sol);
  const server: Server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", part => { body += part; }).on("end", () => {
      const answer = ({ id, method, params = [] }: { id: unknown; method: string; params?: unknown[] }) => {
        const known = answers[method];
        return { jsonrpc: "2.0", id, ...(known ? { result: known(params) } : { error: { code: -32601, message: "Method not found" } }) };
      };
      const call = JSON.parse(body);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(Array.isArray(call) ? call.map(answer) : answer(call)));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sol, close: () => { server.closeAllConnections(); server.close(); } };
}
