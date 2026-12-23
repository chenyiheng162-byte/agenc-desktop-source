#!/usr/bin/env node
// Electron's fuses for the packed app: one byte each in the Electron binary, which switch a part of Electron on or off
// for good. The after-pack hook sets them before anything is signed, since a Mac signature covers the framework they live
// in (scripts/electron-builder-after-pack.cjs). They are read back right then, again before each installer is made from
// the app (scripts/electron-builder-artifact-hooks.cjs), in the finished Mac app (scripts/verify-macos-distribution.mjs)
// and in the program inside the finished .deb (scripts/release/linux-host/build.sh). One wrong switch stops the build.
//
//   node scripts/electron-fuses.mjs <the .app, or the Electron binary> [darwin|linux|win32]
//
// AgenC's program is the app and nothing else: it runs no script as Node, takes no NODE_OPTIONS and no Node inspector, and
// loads app.asar only. On a Mac Electron also checks app.asar against the hash electron-builder writes into Info.plist;
// Electron has no such check on Linux. What the app needs Node for runs on the bundled Core's Node (the wallet, the Market
// bridge in outsideAgents/bridgeRuntime.ts, the update helpers). Windows still runs its bridge on the app's own program, so
// it keeps RunAsNode and app folders.
import { chmodSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

/** What Electron puts in front of its fuses. Then: the version of the list, its length, one character for each fuse. */
const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const VERSION = 1;
const STATES = { 0x30: "off", 0x31: "on", 0x72: "removed" };

/** Version 1 of the list, in its order (Electron's build/fuses/fuses.json5). */
export const FUSES = ["RunAsNode", "EnableCookieEncryption", "EnableNodeOptionsEnvironmentVariable", "EnableNodeCliInspectArguments",
  "EnableEmbeddedAsarIntegrityValidation", "OnlyLoadAppFromAsar", "LoadBrowserProcessSpecificV8Snapshot",
  "GrantFileProtocolExtraPrivileges", "WasmTrapHandlers"];

/**
 * The fuses a build for `platform` ships. `testCdp`: a throwaway CDP test build (AGENC_TEST_CDP=1, which a release refuses:
 * scripts/plan-paid-jobs.mjs) keeps the Node inspector for the update lab (docs/update-releases.md).
 *
 * Cookie encryption stays off: with it every start would ask the keychain or keyring for AgenC's entry, which today only
 * happens once a person saves a key or opens Market, and a store that was encrypted once is lost when it is turned off again.
 */
export function fuseSettings({ platform, testCdp = false }) {
  const windows = platform === "win32";
  return {
    RunAsNode: windows,
    EnableCookieEncryption: false,
    EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: testCdp === true,
    EnableEmbeddedAsarIntegrityValidation: platform === "darwin",
    OnlyLoadAppFromAsar: !windows,
    LoadBrowserProcessSpecificV8Snapshot: false,
    GrantFileProtocolExtraPrivileges: true,
    WasmTrapHandlers: true,
  };
}

/** What to set and read in a packed app: the .app itself on a Mac, the program in the app's folder elsewhere. */
export function fuseTarget(app, platform, { executableName, appInfo }) {
  if (platform === "darwin") return app;
  return join(app, platform === "win32" ? `${appInfo.productFilename}.exe` : executableName);
}

/** The file that carries the fuses: a Mac app's Electron Framework, the program itself elsewhere. */
function fuseFile(app) {
  return realpathSync(app.endsWith(".app") ? join(app, "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework") : app);
}

/** Every list in the file: a universal Mac binary holds one for each processor. */
function wires(bytes, file) {
  const found = [];
  for (let at = bytes.indexOf(SENTINEL); at !== -1; at = bytes.indexOf(SENTINEL, at + 1)) {
    const start = at + SENTINEL.length;
    if (bytes[start] !== VERSION) throw new Error(`${file} has a fuse list of version ${bytes[start]}, and this build knows version ${VERSION}`);
    const length = bytes[start + 1];
    if (length > FUSES.length) {
      throw new Error(`${file} has ${length} fuses and this build decides ${FUSES.length}: add the new ones to scripts/electron-fuses.mjs`);
    }
    found.push({ start: start + 2, length });
  }
  if (found.length === 0) throw new Error(`${file} has no Electron fuses`);
  return found;
}

function states(bytes, { start, length }) {
  return Object.fromEntries(FUSES.slice(0, length).map((name, index) => [name, STATES[bytes[start + index]] ?? `unknown (${bytes[start + index]})`]));
}

/** The fuses of `app` by name: "on", "off" or "removed". An Electron without the newest ones does not name them. */
export function readFuses(app) {
  const file = fuseFile(app);
  const bytes = readFileSync(file);
  const [first, ...others] = wires(bytes, file).map(wire => states(bytes, wire));
  if (others.some(other => JSON.stringify(other) !== JSON.stringify(first))) throw new Error(`${file} has a different fuse list for each processor`);
  return first;
}

/** Throws unless each fuse of `app` is as `settings` say. Returns them. */
export function assertFuses(app, settings) {
  const fuses = readFuses(app);
  const wrong = Object.entries(fuses).filter(([name, state]) => state !== (settings[name] ? "on" : "off"))
    .map(([name, state]) => `${name} is ${state}, not ${settings[name] ? "on" : "off"}`);
  if (wrong.length > 0) throw new Error(`Electron fuses of ${app}: ${wrong.join("; ")}`);
  return fuses;
}

/** Set the fuses of the packed app, then read them back. The file is replaced whole, so no other copy of it changes. */
export function setFuses(app, settings) {
  const file = fuseFile(app);
  const bytes = readFileSync(file);
  for (const { start, length } of wires(bytes, file)) {
    FUSES.slice(0, length).forEach((name, index) => {
      if (STATES[bytes[start + index]] === "removed") throw new Error(`${file} was built without the fuse ${name}`);
      bytes[start + index] = settings[name] ? 0x31 : 0x30;
    });
  }
  const next = `${file}.fuses`;
  try {
    writeFileSync(next, bytes, { flag: "wx" });
    chmodSync(next, statSync(file).mode);
    renameSync(next, file);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  return assertFuses(app, settings);
}

/** electron-builder writes the hash Electron checks app.asar against into a Mac app's Info.plist. Without it no window would open. */
export function assertAsarHash(app) {
  const plist = readFileSync(join(app, "Contents", "Info.plist"), "utf8");
  const [, kept] = /<key>ElectronAsarIntegrity<\/key>\s*<dict>\s*<key>Resources\/app\.asar<\/key>\s*<dict>\s*<key>algorithm<\/key>\s*<string>SHA256<\/string>\s*<key>hash<\/key>\s*<string>([a-f0-9]{64})<\/string>/.exec(plist) ?? [];
  if (kept === undefined) throw new Error(`${app} has no hash of its app.asar in Info.plist, and Electron would refuse to start it`);
  const asar = createRequire(import.meta.url)("@electron/asar");
  const header = asar.getRawHeader(join(app, "Contents", "Resources", "app.asar")).headerString;
  if (createHash("sha256").update(header).digest("hex") !== kept) throw new Error(`${app}: app.asar is not the one Info.plist names`);
}

/** Check a packed app as its platform ships it. `app`: the .app on a Mac, the Electron binary elsewhere. Returns one line to print. */
export function checkPackedFuses(app, { platform, testCdp = false }) {
  const fuses = assertFuses(app, fuseSettings({ platform, testCdp }));
  if (platform === "darwin") assertAsarHash(app);
  return `[electron-fuses] ${Object.entries(fuses).map(([name, state]) => `${name} ${state}`).join(", ")}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [app, platform = app?.endsWith(".app") ? "darwin" : process.platform, ...rest] = process.argv.slice(2);
  if (!app || rest.length > 0 || !["darwin", "linux", "win32"].includes(platform)) {
    throw new Error("Expected the .app or the Electron binary, and optionally darwin, linux or win32");
  }
  console.log(checkPackedFuses(resolve(app), { platform }));
}
