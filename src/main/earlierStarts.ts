import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { CLEAN_START_SCRIPT, CLEAN_START_SHELL, DEB_RELAUNCH_HELPER_SOURCE } from "./debPackageUpdater.js";

/**
 * AgenC Desktop up to 0.1.38 ran two scripts of its own on this program as Node (ELECTRON_RUN_AS_NODE=1). A Mac or Linux
 * build is only the app now (scripts/electron-fuses.mjs), so such a start arrives here as a start of the app:
 *
 * - the Market bridge, from the entry Connect wrote into an agent's settings, or from what pairing gave to paste. The app
 *   renews the entries it wrote itself (MarketConnections.renewEntries), but an agent can start before the app does.
 * - the helper that opens this version once the earlier .deb that installed it has quit. The earlier version starts it.
 *
 * On Linux both go on, on the bundled Core's Node, with this process waiting: its standard input and output are the
 * agent's or the updater's. Any other start with that variable is a normal start of the app.
 */
export type EarlierStart = { readonly kind: "bridge" | "relaunch"; readonly args: readonly string[] };

export function earlierStart(launch: {
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  /** process.argv after the program. */
  readonly args: readonly string[];
  readonly resourcesPath: string;
}): EarlierStart | null {
  if (!launch.packaged || launch.platform === "win32" || !launch.env.ELECTRON_RUN_AS_NODE) return null;
  const [first, second, ...rest] = launch.args;
  if (first === undefined) return null;
  const bridge = join(launch.resourcesPath, "outside-agents", "market-bridge.mjs");
  if (resolve(first) === bridge) return { kind: "bridge", args: [bridge, ...launch.args.slice(1)] };
  if (launch.platform === "linux" && first === "-e" && second === DEB_RELAUNCH_HELPER_SOURCE && rest.length === 0) {
    return { kind: "relaunch", args: ["-e", DEB_RELAUNCH_HELPER_SOURCE] };
  }
  return null;
}

/** What the agent's own log shows on a Mac. */
export const EARLIER_ENTRY_LINE = "AgenC Market: an earlier AgenC Desktop made this connection and it no longer starts. " +
  "Open AgenC Desktop to renew it, or pair this client again.\n";

/** Runs one, or says why not, and returns the exit code of this process, which ends right after. */
export function runEarlierStart(start: EarlierStart, options: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly core: () => { readonly nodeCommand: string; readonly nodeLibraryPath?: string } | undefined;
  readonly say: (line: string) => void;
}): number {
  if (options.platform === "darwin") {
    // macOS counts this process as AgenC running: while it waited, AgenC would not open. And an agent closes its end of
    // the pipes once the process it started ends, so the bridge could not go on alone.
    options.say(EARLIER_ENTRY_LINE);
    return 1;
  }
  let core: ReturnType<typeof options.core>;
  try { core = options.core(); } catch (error) { options.say(`AgenC: ${error instanceof Error ? error.message : String(error)}\n`); return 1; }
  if (core === undefined) { options.say("AgenC Desktop is missing files. Install it again.\n"); return 1; }
  const library = core.nodeLibraryPath === undefined ? {} : { LD_LIBRARY_PATH: core.nodeLibraryPath };
  if (start.kind === "relaunch") {
    // As the updater starts it: nothing in its environment, and none of this process's other descriptors.
    return spawnSync(CLEAN_START_SHELL, ["-c", CLEAN_START_SCRIPT, "agenc-relaunch", core.nodeCommand, ...start.args],
      { cwd: "/", env: library, stdio: "inherit" }).status ?? 1;
  }
  const { ELECTRON_RUN_AS_NODE: _, ...env } = options.env;
  return spawnSync(core.nodeCommand, start.args, { env: { ...env, ...library }, stdio: "inherit" }).status ?? 1;
}
