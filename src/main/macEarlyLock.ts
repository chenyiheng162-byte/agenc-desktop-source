import { app } from "electron";
import { join } from "node:path";
import { earlierStart, runEarlierStart } from "./earlierStarts.js";
import { DROPPED_ENVIRONMENT, LAUNCH_PARENT_PID, refusedSwitch, runsUnderAnotherName } from "./launchSnapshot.js";
import { startMacInstance } from "./macUpdateStartup.js";
import { startAppSignatureCheck } from "./macAppSignature.js";
import { resolvePrivateCoreRuntime } from "./privateCoreRuntime.js";

// Reject a forbidden launch before it can acknowledge an update or acquire the profile lock.
const refused = refusedSwitch(app.isPackaged, process.argv.slice(1), name => app.commandLine.hasSwitch(name));
if (refused !== null || runsUnderAnotherName(app.isPackaged, app.getAppPath())) {
  process.stderr.write(refused !== null ? `AgenC does not start with --${refused}.\n` : "AgenC starts only under its own name.\n");
  process.exit(1);
}

// A script an earlier AgenC Desktop still starts on this program: before any lock or window, and never as the app.
const earlier = earlierStart({ packaged: app.isPackaged, platform: process.platform, env: process.env,
  args: process.argv.slice(1), resourcesPath: process.resourcesPath });
if (earlier !== null) {
  app.dock?.hide();
  process.exit(runEarlierStart(earlier, { platform: process.platform, env: process.env,
    core: () => resolvePrivateCoreRuntime(), say: line => { process.stderr.write(line); } }));
}

if (app.isPackaged) for (const name of DROPPED_ENVIRONMENT) delete process.env[name];

// Report the lock winner before module-level service setup or Electron readiness.
export const macLock = process.platform === "darwin" && app.isPackaged ? startMacInstance({
  executable: process.execPath, version: app.getVersion(), profile: app.getPath("userData"),
  parentPid: LAUNCH_PARENT_PID, inspector: join(process.resourcesPath, "bundle-processes"),
  requestLock: () => app.requestSingleInstanceLock(),
}) : undefined;

// Let codesign run while the rest of main loads. Only the lock winner
// starts it. Each consumer still waits and handles verification failure.
if (macLock) startAppSignatureCheck();
