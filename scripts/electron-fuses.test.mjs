/** Electron's fuses in the packed app: which ones a build ships, how they are set and read back, and where the build checks them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FUSES, assertAsarHash, assertFuses, checkPackedFuses, fuseSettings, fuseTarget, readFuses, setFuses } from "./electron-fuses.mjs";

const require = createRequire(import.meta.url);
const repo = join(import.meta.dirname, "..");
const read = path => readFileSync(join(repo, path), "utf8");
const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
/** Electron 33 as it is downloaded, and Electron 45 with its ninth fuse. */
const STOCK = ["10110001", "101100011"];

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), "agenc-fuses-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** A stand-in for an Electron binary: bytes around one fuse list for each processor. */
function electron(path, lists, version = 1) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat(lists.flatMap(list =>
    [Buffer.alloc(4096, 7), Buffer.from(SENTINEL), Buffer.from([version, list.length]), Buffer.from(list), Buffer.alloc(512, 7)])), { mode: 0o755 });
  return path;
}

const LINUX = {
  RunAsNode: "off", EnableCookieEncryption: "off", EnableNodeOptionsEnvironmentVariable: "off", EnableNodeCliInspectArguments: "off",
  EnableEmbeddedAsarIntegrityValidation: "off", OnlyLoadAppFromAsar: "on", LoadBrowserProcessSpecificV8Snapshot: "off",
  GrantFileProtocolExtraPrivileges: "on", WasmTrapHandlers: "on",
};
const EXPECTED = {
  linux: LINUX,
  darwin: { ...LINUX, EnableEmbeddedAsarIntegrityValidation: "on" },
  // Windows starts its Market bridge on the app's own program.
  win32: { ...LINUX, RunAsNode: "on", OnlyLoadAppFromAsar: "off" },
};
const without = ({ WasmTrapHandlers: _, ...rest }) => rest;

test("each platform ships exactly its fuses, with Electron 33 and with Electron 45", t => {
  for (const [platform, expected] of Object.entries(EXPECTED)) {
    for (const stock of STOCK) {
      const app = electron(join(folder(t), "electron"), [stock]);
      assert.deepEqual(setFuses(app, fuseSettings({ platform })), stock.length === 9 ? expected : without(expected), `${platform} ${stock.length}`);
      assert.deepEqual(readFuses(app), stock.length === 9 ? expected : without(expected));
    }
  }
});

test("only a CDP test build keeps the Node inspector, and nothing else changes with it", t => {
  for (const [platform, expected] of Object.entries(EXPECTED)) {
    const app = electron(join(folder(t), "electron"), [STOCK[0]]);
    assert.deepEqual(setFuses(app, fuseSettings({ platform, testCdp: true })), { ...without(expected), EnableNodeCliInspectArguments: "on" }, platform);
    assert.throws(() => assertFuses(app, fuseSettings({ platform })), /EnableNodeCliInspectArguments is on, not off$/);
  }
});

test("a downloaded Electron is refused with every fuse that is wrong, and so is one wrong fuse", t => {
  const app = electron(join(folder(t), "electron"), [STOCK[0]]);
  assert.throws(() => checkPackedFuses(app, { platform: "linux" }),
    /RunAsNode is on, not off; EnableNodeOptionsEnvironmentVariable is on, not off; EnableNodeCliInspectArguments is on, not off; OnlyLoadAppFromAsar is off, not on$/);
  assert.match(checkPackedFuses(electron(join(folder(t), "electron"), ["00000101"]), { platform: "linux" }), /^\[electron-fuses\] RunAsNode off, .*OnlyLoadAppFromAsar on/);
  for (let index = 0; index < 8; index += 1) {
    const flipped = [..."00000101"].map((state, at) => at === index ? String(1 - Number(state)) : state).join("");
    assert.throws(() => checkPackedFuses(electron(join(folder(t), "electron"), [flipped]), { platform: "linux" }), new RegExp(`: ${FUSES[index]} is o(n|ff), not o(n|ff)$`));
  }
});

test("a fuse this build does not know, a removed one, another list version and a file without fuses all stop the build unchanged", t => {
  for (const [lists, version, why] of [
    [["1011000111"], 1, /has 10 fuses and this build decides 9/], [["r0110001"], 1, /built without the fuse RunAsNode/],
    [[STOCK[0]], 2, /fuse list of version 2/], [[], 1, /has no Electron fuses/],
  ]) {
    const app = electron(join(folder(t), "electron"), lists, version);
    const before = readFileSync(app);
    assert.throws(() => setFuses(app, fuseSettings({ platform: "linux" })), why);
    assert.deepEqual(readFileSync(app), before);
    assert.deepEqual(readdirSync(dirname(app)), ["electron"]);
  }
});

test("a binary with two processors is set in both, and one that differs is refused", t => {
  const app = electron(join(folder(t), "electron"), [STOCK[0], STOCK[0]]);
  setFuses(app, fuseSettings({ platform: "darwin" }));
  assert.equal(readFileSync(app, "latin1").split(`${SENTINEL}\x01\x0800001101`).length, 3);
  assert.throws(() => readFuses(electron(join(folder(t), "electron"), ["00001101", "10001101"])), /different fuse list for each processor/);
});

test("only the packed file changes: same mode, no file beside it, and another link keeps the downloaded bytes", t => {
  const root = folder(t);
  const downloaded = electron(join(root, "dist", "electron"), [STOCK[0]]);
  mkdirSync(join(root, "packed"));
  const packed = join(root, "packed", "agenc-desktop");
  linkSync(downloaded, packed);
  setFuses(packed, fuseSettings({ platform: "linux" }));
  assert.equal(readFuses(downloaded).RunAsNode, "on");
  assert.equal(readFuses(packed).RunAsNode, "off");
  assert.equal(statSync(packed).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(dirname(packed)), ["agenc-desktop"]);
});

/** Packs `source` and returns the archive's header. The library resolves before its file is on the disk. */
async function pack(source, archive) {
  const asar = require("@electron/asar");
  await asar.createPackage(source, archive);
  for (let tries = 0; tries < 500; tries += 1) {
    asar.uncache(archive);
    try {
      if (asar.extractFile(archive, "package.json").equals(readFileSync(join(source, "package.json")))) return asar.getRawHeader(archive).headerString;
    } catch { /* not there yet */ }
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error("the archive did not arrive");
}

async function macApp(t, plist) {
  const app = join(folder(t), "AgenC.app");
  electron(join(app, "Contents/Frameworks/Electron Framework.framework/Electron Framework"), ["00001101"]);
  const source = join(dirname(app), "source");
  mkdirSync(source);
  writeFileSync(join(source, "package.json"), "{}");
  mkdirSync(join(app, "Contents/Resources"));
  const archive = join(app, "Contents/Resources/app.asar");
  writeFileSync(join(app, "Contents/Info.plist"), plist(createHash("sha256").update(await pack(source, archive)).digest("hex")));
  return { app, archive, source };
}

const integrity = hash => `<plist><dict>
    <key>ElectronAsarIntegrity</key>
    <dict>
      <key>Resources/app.asar</key>
      <dict>
        <key>algorithm</key>
        <string>SHA256</string>
        <key>hash</key>
        <string>${hash}</string>
      </dict>
    </dict>
</dict></plist>`;

test("a Mac app must also name the hash of the app.asar it carries", async t => {
  const { app, archive, source } = await macApp(t, integrity);
  assert.match(checkPackedFuses(app, { platform: "darwin" }), /EnableEmbeddedAsarIntegrityValidation on/);
  // Another app.asar with the same names.
  writeFileSync(join(source, "package.json"), `{"main":"other.js"}`);
  await pack(source, archive);
  assert.throws(() => assertAsarHash(app), /app\.asar is not the one Info\.plist names/);
  const none = await macApp(t, () => "<plist><dict></dict></plist>");
  assert.throws(() => checkPackedFuses(none.app, { platform: "darwin" }), /has no hash of its app\.asar in Info\.plist/);
});

test("the Electron this app builds with has fuses this build knows, and they can be set", { skip: !existsSync(join(repo, "node_modules/electron/dist")) }, t => {
  const dist = join(repo, "node_modules/electron/dist");
  const file = process.platform === "darwin" ? join(dist, "Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework")
    : join(dist, process.platform === "win32" ? "electron.exe" : "electron");
  assert.equal(readFuses(file).RunAsNode, "on", "a copy straight from the download");
  const copy = join(folder(t), "electron");
  writeFileSync(copy, readFileSync(file));
  assert.equal(setFuses(copy, fuseSettings({ platform: "linux" })).RunAsNode, "off");
});

test("the program is found where electron-builder packs it", () => {
  const packager = { executableName: "agenc-desktop", appInfo: { productFilename: "AgenC" } };
  assert.equal(fuseTarget("/out/AgenC.app", "darwin", packager), "/out/AgenC.app");
  assert.equal(fuseTarget("/out/linux-unpacked", "linux", packager), "/out/linux-unpacked/agenc-desktop");
  assert.equal(fuseTarget("/out/win-unpacked", "win32", packager), "/out/win-unpacked/AgenC.exe");
});

/** What the after-pack hook reads of a packed app, with a stand-in Electron in it. */
function packedApp(t, platform, { testCdp = false } = {}) {
  const appOutDir = folder(t);
  const app = platform === "darwin" ? join(appOutDir, "AgenC.app") : appOutDir;
  const resources = platform === "darwin" ? join(app, "Contents/Resources") : join(app, "resources");
  for (const bundle of ["main", "renderer"]) {
    mkdirSync(join(resources, "app/out", bundle), { recursive: true });
    writeFileSync(join(resources, "app/out", bundle, "build-switches.json"), JSON.stringify({ schemaVersion: 1, codexPlanPaidJobs: true, testCdp }));
  }
  const program = electron(platform === "darwin" ? join(app, "Contents/Frameworks/Electron Framework.framework/Electron Framework")
    : join(app, platform === "win32" ? "AgenC.exe" : "agenc-desktop"), [STOCK[0]]);
  return { program, context: { appOutDir, electronPlatformName: platform,
    packager: { executableName: "agenc-desktop", appInfo: { productFilename: "AgenC" }, projectDir: repo } } };
}

test("the after-pack hook sets them in the packed program and gives back the check the installer hook repeats", async t => {
  const { setPackedFuses } = require("./electron-builder-after-pack.cjs");
  for (const platform of ["linux", "win32"]) {
    const { program, context } = packedApp(t, platform);
    const check = await setPackedFuses(context);
    assert.deepEqual(readFuses(program), without(EXPECTED[platform]));
    assert.match(check(), /^\[electron-fuses\] /);
    electron(program, [STOCK[0]]);
    assert.throws(check, /Electron fuses of .*EnableNodeOptionsEnvironmentVariable is on, not off/);
  }
  // Without the hash electron-builder writes, the Mac app would open no window: the build stops.
  await assert.rejects(setPackedFuses(packedApp(t, "darwin").context), /ENOENT.*Info\.plist/);
});

test("the inspector follows the packed app's own record, never the environment packaging runs in", async t => {
  const { setPackedFuses } = require("./electron-builder-after-pack.cjs");
  const saved = { build: process.env.AGENC_ALLOW_NON_MAIN_BUILD, cdp: process.env.AGENC_TEST_CDP };
  t.after(() => {
    for (const [name, value] of [["AGENC_ALLOW_NON_MAIN_BUILD", saved.build], ["AGENC_TEST_CDP", saved.cdp]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  process.env.AGENC_ALLOW_NON_MAIN_BUILD = "1";
  process.env.AGENC_TEST_CDP = "1";
  const release = packedApp(t, "linux");
  await setPackedFuses(release.context);
  assert.equal(readFuses(release.program).EnableNodeCliInspectArguments, "off");
  delete process.env.AGENC_TEST_CDP;
  const lab = packedApp(t, "linux", { testCdp: true });
  await setPackedFuses(lab.context);
  assert.equal(readFuses(lab.program).EnableNodeCliInspectArguments, "on");
  process.env.AGENC_ALLOW_NON_MAIN_BUILD = "0";
  await assert.rejects(setPackedFuses(packedApp(t, "linux", { testCdp: true }).context), /cannot package a CDP test build/);
});

test("an installer is made only from an app whose fuses are still right", async t => {
  const hook = require("./electron-builder-after-pack.cjs");
  const path = require.resolve("./electron-builder-after-pack.cjs"), hooks = require.resolve("./electron-builder-artifact-hooks.cjs");
  const { program, context } = packedApp(t, "linux");
  // The part of the after-pack hook that needs no Core, wallet or job room.
  require.cache[path].exports = async packed => ({ checkFuses: await hook.setPackedFuses(packed) });
  delete require.cache[hooks];
  t.after(() => { require.cache[path].exports = hook; delete require.cache[hooks]; });
  const config = require("./electron-builder-artifact-hooks.cjs")({ projectDir: repo });
  const finished = [];
  context.packager.info = { disposeOnBuildFinish: dispose => finished.push(dispose) };
  await config.afterPack(context);
  await config.artifactBuildStarted();
  electron(program, ["10000101"]);
  await assert.rejects(config.artifactBuildStarted(), /RunAsNode is on, not off/);
  for (const dispose of finished) await dispose();
});

test("the fuses are set before anything is staged or signed, and the finished packages are read again", () => {
  const hook = read("scripts/electron-builder-after-pack.cjs");
  const set = hook.indexOf("await setPackedFuses(context)");
  assert.ok(set > hook.indexOf("plan.checkPackedPlanSwitch(resourcesDirectory(context))"));
  assert.ok(set < hook.indexOf('require("./build-wallet-process.cjs")'));
  assert.match(read("scripts/verify-macos-distribution.mjs"), /checkPackedFuses\(appPath, \{ platform: "darwin", testCdp: packedAppTestCdp\(resources\) \}\)/);
  // The public source has no build host's script.
  const host = "scripts/release/linux-host/build.sh";
  const linux = existsSync(new URL(`../${host}`, import.meta.url)) ? read(host) : null;
  if (linux !== null) for (const line of ['node scripts/electron-fuses.mjs "$DEB_ROOT/opt/AgenC/agenc-desktop" linux',
    "node scripts/electron-fuses.mjs dist/updates/linux-x64/linux-unpacked/agenc-desktop linux",
    "node scripts/electron-fuses.mjs dist/updates/win32-x64/win-unpacked/AgenC.exe win32"]) assert.ok(linux.includes(`\n${line}\n`), line);
  assert.match(JSON.parse(read("package.json")).scripts["test:packaging"], /scripts\/electron-fuses\.test\.mjs/);
});
