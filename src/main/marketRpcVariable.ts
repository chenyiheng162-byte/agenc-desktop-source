/**
 * AGENC_MARKET_RPC_URL, the person's own Solana connection (`marketRpcUrl` in market/marketBoot.ts). The address usually
 * holds a key, and only Market reads it. So it leaves this process's environment before the rest of the app loads
 * (index.ts imports this right after the launch snapshot), and no program the app starts has it: not Core and the
 * commands of its agents, nor git, gh, a sign-in, an installer, a model server, a setup script, an editor or the browser.
 * A terminal tab the person opens has their environment and gets it back, and so does a new version that an update starts.
 */
const NAME = "AGENC_MARKET_RPC_URL";
let kept: string | undefined;

/** Take the variable out of this process's environment, and remember it here. */
export function keepMarketRpc(): void {
  if (process.env[NAME] === undefined) return;
  kept = process.env[NAME];
  delete process.env[NAME];
}

/** What was taken, as an environment to add to the one of a reader named above. Empty when it was not set. */
export function marketRpcEnvironment(): NodeJS.ProcessEnv {
  return kept === undefined ? {} : { [NAME]: kept };
}

/** Start something with the variable back in its place: a new version of the app gets all the person launched this one with. */
export function withMarketRpc<T>(start: () => T): T {
  Object.assign(process.env, marketRpcEnvironment());
  try { return start(); } finally { keepMarketRpc(); }
}

keepMarketRpc();
