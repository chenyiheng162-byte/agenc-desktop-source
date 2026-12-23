import type { BridgeCommand } from "./harnesses.js";

/**
 * How Desktop starts the Market bridge (market-bridge.mjs) for an outside agent: in its terminal tab or chat, in the
 * entry Connect writes into the agent's own settings, and in the configuration pairing gives the person to paste.
 *
 * An installed Mac or Linux build runs it on the Node of its private Core runtime, as it runs the wallet. The app's own
 * binary is only the app there. Development copies and Windows run it on the app's binary as Node. An AppImage's own
 * paths go when it exits, so Connect and pairing copy that Node and the script out (appImageBridge.ts).
 */
export function bridgeRuntime(options: {
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly execPath: string;
  readonly bridgePath: string;
  /** The private Core runtime, resolved once (packagedCore). */
  readonly core: () => { readonly nodeCommand: string; readonly nodeLibraryPath?: string } | null;
}): BridgeCommand {
  if (bridgeMark(options) === null) return { command: options.execPath, args: [options.bridgePath], env: { ELECTRON_RUN_AS_NODE: "1" } };
  const core = options.core();
  if (core === null) throw new Error("Install the bundled Market runtime to reach Market from this agent.");
  // Core's Node needs libatomic on Linux, which ships beside it.
  return { command: core.nodeCommand, args: [options.bridgePath], env: core.nodeLibraryPath ? { LD_LIBRARY_PATH: core.nodeLibraryPath } : {} };
}

/**
 * What Connect writes on each connection it makes (MarketConnections' `bridgeMark`): its entry starts the bridge on the
 * bundled Core's Node. A connection of an installed Mac or Linux build without it was made by an earlier AgenC Desktop,
 * and its entry is renewed. An AppImage's entry starts the copy its version made (appImageBridge.ts), so the mark names
 * that version and the next one renews the entry. Null where the bridge did not change.
 */
export function bridgeMark(options: {
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  /** This version, where the entry starts a copy of the bridge. */
  readonly copiedBy?: string | null;
}): string | null {
  if (!options.packaged || options.platform === "win32") return null;
  return options.copiedBy ? `core-node, copied by ${options.copiedBy}` : "core-node";
}
