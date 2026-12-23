/**
 * The ChatGPT plan's test-build switch at packaging. The plan is on in every release from 0.1.25; a throwaway build with
 * AGENC_CODEX_PLAN_PAID_JOBS=0 compiles it off into the app and the job room program, and if packaging ran later
 * without the variable, a check of the environment alone would let such a build through as a release. So both
 * artifacts record what they were compiled with, and packaging reads those records.
 */
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  APP_SWITCHES_FILE, APP_SWITCHES_PATH, appPlanPaidJobs, appSwitchesRecord, assertCatalogPlanSwitch, assertPackagedPlanSwitch,
  testCdpEnabled, buildSwitchesRecord, CATALOG_PATH, catalogPlanPaidJobs, packedAppPlanPaidJobs, planPaidJobsDefine, planPaidJobsOn, checkPackedPlanSwitch, PACKED_CATALOG_PATH,
  packedAppTestCdp,
} from "./plan-paid-jobs.mjs";
import { fuseSettings, fuseTarget } from "./electron-fuses.mjs";

const require = createRequire(import.meta.url);
const { checkPlanSwitch } = require("./electron-builder-before-pack.cjs");

function writeAppRecords(root, main, renderer = main) {
  for (const [target, record] of [["main", main], ["renderer", renderer]]) {
    const path = join(root, "out", target, APP_SWITCHES_FILE);
    mkdirSync(dirname(path), { recursive: true });
    if (record !== null) writeFileSync(path, record);
  }
}

/** A project with the app's record `record` in out/ (none for null), and the Market tools' offline catalog made with `catalog`. */
function project(t, record, catalog) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-plan-switch-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (record !== undefined) {
    writeAppRecords(root, record);
  }
  if (catalog !== undefined) {
    mkdirSync(dirname(join(root, CATALOG_PATH)), { recursive: true });
    writeFileSync(join(root, CATALOG_PATH), typeof catalog === "string" ? catalog : JSON.stringify({ codexPlanPaidJobs: catalog, instructions: "", tools: [] }));
  }
  return root;
}

/**
 * `from` packed into `archive` as electron-builder packs an app. @electron/asar 3.4.1 resolves before its file is
 * flushed (lib/disk.js ends with `out.end()`), so this waits until the archive holds every file its header names.
 */
async function packAsar(from, archive) {
  const asar = require("@electron/asar");
  await asar.createPackageWithOptions(from, archive, {});
  for (let tries = 0; tries < 500; tries++) {
    try {
      const { header, headerSize } = asar.getRawHeader(archive);
      let end = 0;
      const walk = (node) => {
        for (const child of Object.values(node.files ?? {})) {
          if (child.files) walk(child);
          else if ("offset" in child) end = Math.max(end, Number(child.offset) + child.size);
        }
      };
      walk(header);
      if (statSync(archive).size >= 8 + headerSize + end) return;
    } catch {
      // Not whole yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${archive} was not written whole`);
}

/** Runs `run` with the process environment changed as `env` says, then puts it back. */
async function withEnv(env, run) {
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("the app's build writes the switch it compiles in as a file of its main bundle: on, unless exactly 0", () => {
  for (const [env, on] of [
    [{}, true], [{ AGENC_CODEX_PLAN_PAID_JOBS: "0" }, false], [{ AGENC_CODEX_PLAN_PAID_JOBS: "1" }, true],
    [{ AGENC_CODEX_PLAN_PAID_JOBS: "" }, true], [{ AGENC_CODEX_PLAN_PAID_JOBS: "false" }, true], [{ AGENC_CODEX_PLAN_PAID_JOBS: " 0" }, true],
  ]) {
    const emitted = [];
    buildSwitchesRecord(planPaidJobsOn(env)).generateBundle.call({ emitFile: (file) => emitted.push(file) });
    assert.deepEqual(emitted, [{ type: "asset", fileName: APP_SWITCHES_FILE, source: appSwitchesRecord(on) }]);
    assert.deepEqual(JSON.parse(emitted[0].source), { schemaVersion: 1, codexPlanPaidJobs: on, testCdp: false });
    assert.deepEqual(planPaidJobsDefine(env), { __AGENC_CODEX_PLAN_PAID_JOBS__: String(on) });
  }
});

test("CDP requires a throwaway build at compile time and when packaging existing output", async t => {
  assert.equal(testCdpEnabled({}), false);
  assert.throws(() => testCdpEnabled({ AGENC_TEST_CDP: "1" }), /throwaway/);
  assert.equal(testCdpEnabled({ AGENC_ALLOW_NON_MAIN_BUILD: "1", AGENC_TEST_CDP: "1" }), true);
  const root = project(t, appSwitchesRecord(true, true));
  await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "0" }, async () => {
    assert.throws(() => appPlanPaidJobs(root), /cannot package a CDP test build/);
  });
  await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1" }, async () => {
    assert.equal(appPlanPaidJobs(root), true);
  });
});

test("the compiled main accepts and preserves CDP arguments only in the CDP test build", async () => {
  const { loadConfigFromFile } = await import("electron-vite");
  const { build } = await import("esbuild");
  for (const testCdp of [false, true]) {
    const { config } = await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1", AGENC_TEST_CDP: testCdp ? "1" : "0" },
      () => loadConfigFromFile({ command: "build", mode: "production" }, resolve("electron.vite.config.ts")));
    const compiled = await build({ entryPoints: ["src/main/launchSnapshot.ts"], define: config.main.define,
      platform: "node", format: "esm", write: false });
    const url = "data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64");
    await withEnv({ AGENC_TEST_CDP: testCdp ? "0" : "1" }, async () => {
      const { rejectsDebugLaunch, relaunchArgs } = await import(url);
      const args = ["--remote-debugging-port", "0", "--profile=test"];
      assert.equal(rejectsDebugLaunch(true, args, () => false), !testCdp);
      assert.deepEqual(relaunchArgs(args), testCdp ? args : ["--profile=test"]);
    });
  }
});

test("the configured Vite targets emit matching records and build the bridge catalog for either mode", async (t) => {
  const { loadConfigFromFile } = await import("electron-vite");
  const { build } = await import("vite");
  const root = project(t);
  const input = join(root, "entry.js");
  writeFileSync(input, "console.log(__AGENC_CODEX_PLAN_PAID_JOBS__);");
  for (const on of [true, false]) {
    const { config } = await withEnv({ AGENC_CODEX_PLAN_PAID_JOBS: on ? "1" : "0" }, () =>
      loadConfigFromFile({ command: "build", mode: "production" }, resolve("electron.vite.config.ts")));
    // Build tiny entries with the production plugins. Change the environment after loading
    // the config to verify that the generated catalog uses the captured compiler define.
    await withEnv({ AGENC_CODEX_PLAN_PAID_JOBS: on ? "0" : "1" }, async () => {
      for (const target of ["main", "renderer"]) {
        // electron-vite 6 passes the main process options through rolldownOptions
        // while Vite 7 takes rollupOptions for the renderer.
        const entry = { input, output: { entryFileNames: "entry.js" } };
        await build({
          configFile: false, envFile: false, root, publicDir: false, logLevel: "silent",
          plugins: config[target].plugins, define: config[target].define,
          build: { outDir: join(root, "out", target), minify: false, rollupOptions: entry, rolldownOptions: entry },
        });
        assert.ok(readFileSync(join(root, "out", target, "entry.js"), "utf8").includes(`console.log(${on})`));
      }
    });
    assert.equal(appPlanPaidJobs(root), on);
    const builder = require("js-yaml").load(readFileSync(resolve("electron-builder.yml"), "utf8"));
    const bridge = builder.extraResources.find(entry => entry.to === "outside-agents");
    assert.equal(join(bridge.from, "market-tools.json"), join(CATALOG_PATH));
    const bytes = readFileSync(join(root, CATALOG_PATH));
    assert.equal(readFileSync(join(root, "out/main/market-tools.sha256"), "utf8"), createHash("sha256").update(bytes).digest("hex"));
    const catalog = JSON.parse(bytes);
    assert.equal(catalog.codexPlanPaidJobs, on);
    const work = catalog.tools.find(tool => tool.name === "market_work");
    assert.equal(work.inputSchema.properties.agent.description.includes("ChatGPT plan or Codex login = codex-plan"), on);
    for (const file of ["market-bridge.mjs", "paired-client.mjs", "purchase-intent.mjs"]) {
      assert.deepEqual(readFileSync(join(root, bridge.from, file)), readFileSync(resolve("src/main/outsideAgents", file)));
    }
    await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1" }, () => checkPlanSwitch(root));
  }
});

test("a packed app says itself whether it is a CDP test build, and a release refuses one", async (t) => {
  for (const testCdp of [false, true]) {
    const resources = project(t);
    writeAppRecords(join(resources, "app"), appSwitchesRecord(true, testCdp));
    await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1", AGENC_TEST_CDP: testCdp ? "0" : "1" }, async () => assert.equal(packedAppTestCdp(resources), testCdp));
    if (testCdp) await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "0" }, async () => assert.throws(() => packedAppTestCdp(resources), /cannot package a CDP test build/));
  }
});

test("packaging reads the app's record, and refuses an app with none", (t) => {
  assert.equal(appPlanPaidJobs(project(t, appSwitchesRecord(true))), true);
  assert.equal(appPlanPaidJobs(project(t, appSwitchesRecord(false))), false);
  assert.throws(() => appPlanPaidJobs(project(t, null)), /build-switches\.json is missing/);
  for (const broken of ["{", "{}", JSON.stringify({ schemaVersion: 1, codexPlanPaidJobs: "false" }), JSON.stringify({ schemaVersion: 2, codexPlanPaidJobs: false })])
    assert.throws(() => appPlanPaidJobs(project(t, broken)), /build-switches\.json/);
});

test("after packing, the switch is read from the packed app.asar, or its app folder, whatever out/ says by then", async (t) => {
  // An app packed with the plan off, as a throwaway build with AGENC_CODEX_PLAN_PAID_JOBS=0 makes it.
  const app = project(t, appSwitchesRecord(false));
  const resources = join(app, "packed", "resources");
  mkdirSync(resources, { recursive: true });
  // out/ is put in app.asar under out/, as electron-builder packs it ("files: out/**").
  const tree = join(app, "tree");
  writeAppRecords(tree, appSwitchesRecord(false));
  writeFileSync(join(tree, "package.json"), "{}");
  await packAsar(tree, join(resources, "app.asar"));
  // out/ says on by then (a later build): what ships is still off.
  writeFileSync(join(app, APP_SWITCHES_PATH), appSwitchesRecord(true));
  assert.equal(packedAppPlanPaidJobs(resources), false);
  assert.throws(() => assertPackagedPlanSwitch({ app: packedAppPlanPaidJobs(resources), allow: false }), /the app was built with AGENC_CODEX_PLAN_PAID_JOBS=0/);
  // A build with asar off ships the same tree as a folder.
  const folder = join(app, "folder", "resources");
  writeAppRecords(join(folder, "app"), appSwitchesRecord(true));
  assert.equal(packedAppPlanPaidJobs(folder), true);
  assert.doesNotThrow(() => assertPackagedPlanSwitch({ app: packedAppPlanPaidJobs(folder), allow: false }));
  // A packed app with no record is not known to be on.
  const bare = join(app, "bare");
  mkdirSync(join(bare, "out", "main"), { recursive: true });
  writeFileSync(join(bare, "out", "main", "index.js"), "");
  const none = join(app, "none", "resources");
  mkdirSync(none, { recursive: true });
  await packAsar(bare, join(none, "app.asar"));
  assert.throws(() => packedAppPlanPaidJobs(none), /the packed app's out\/main\/build-switches\.json is missing/);
  assert.throws(() => packedAppPlanPaidJobs(join(app, "nothing")), /the packed app's out\/main\/build-switches\.json is missing/);
});

test("the packed renderer record is required and must match main, even in a throwaway build", async (t) => {
  for (const renderer of [null, "{}", appSwitchesRecord(false)]) {
    const root = project(t, appSwitchesRecord(true));
    const tree = join(root, "tree");
    writeAppRecords(tree, appSwitchesRecord(true), renderer);
    await packAsar(tree, join(root, "app.asar"));
    assert.throws(() => packedAppPlanPaidJobs(root), /renderer.*(missing|does not say|different)/);
  }
});

test("afterPack compares the installed catalog with the packed app, independent of the build output", async (t) => {
  const root = project(t, appSwitchesRecord(true), true);
  const resources = join(root, "resources");
  const catalog = join(resources, PACKED_CATALOG_PATH);
  mkdirSync(dirname(catalog), { recursive: true });
  const tree = join(root, "tree");
  writeAppRecords(tree, appSwitchesRecord(true));
  writeFileSync(join(tree, "out/main/market-tools.sha256"), createHash("sha256").update(readFileSync(join(root, CATALOG_PATH))).digest("hex"));
  await packAsar(tree, join(resources, "app.asar"));
  assert.throws(() => checkPackedPlanSwitch(resources), /ENOENT.*market-tools.json/);
  writeFileSync(catalog, JSON.stringify({ codexPlanPaidJobs: false }));
  assert.throws(() => checkPackedPlanSwitch(resources), /offline catalog.*plan off.*app with it on/);
  writeFileSync(catalog, JSON.stringify({ codexPlanPaidJobs: true, instructions: "stale" }));
  assert.throws(() => checkPackedPlanSwitch(resources), /differs from the digest in the packed app/);
  writeFileSync(catalog, readFileSync(join(root, CATALOG_PATH)));
  assert.equal(checkPackedPlanSwitch(resources), true);
});

test("every installer target gets a distinct test filename in the resolved builder config", async () => {
  const { getConfig } = require("app-builder-lib/out/util/config/config.js");
  for (const testBuild of [false, true]) {
    const config = await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: testBuild ? "1" : "0" },
      () => getConfig(process.cwd(), "electron-builder.yml"));
    for (const target of ["nsis", "deb", "appImage", "dmg", "mac", "snap"]) {
      assert.equal(config[target]?.artifactName?.endsWith("-test.${ext}") === true, testBuild, target);
    }
  }
});

/** A stand-in for the packed Electron with `settings` as its fuses, named as `packager` names it, and on a Mac the app.asar hash. */
function writePackedElectron(app, platform, packager, settings = fuseSettings({ platform })) {
  Object.assign(packager, { executableName: "agenc-desktop", appInfo: { productFilename: "AgenC" } });
  const target = fuseTarget(app, platform, packager);
  const file = platform === "darwin" ? join(app, "Contents/Frameworks/Electron Framework.framework/Electron Framework") : target;
  mkdirSync(dirname(file), { recursive: true });
  const states = Object.values(settings).map(on => on ? "1" : "0").join("");
  writeFileSync(file, Buffer.concat([Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), Buffer.from([1, states.length]), Buffer.from(states)]));
  if (platform !== "darwin") return;
  const { headerString } = require("@electron/asar").getRawHeader(join(app, "Contents/Resources/app.asar"));
  writeFileSync(join(app, "Contents/Info.plist"), `<key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>algorithm</key>
    <string>SHA256</string><key>hash</key><string>${createHash("sha256").update(headerString).digest("hex")}</string></dict></dict>`);
}

test("prepackaged throwaway installers require matching app, catalog and checked room bytes, and the platform's fuses", async (t) => {
  const { Packager } = require("app-builder-lib");
  const { getConfig } = require("app-builder-lib/out/util/config/config.js");
  const config = await getConfig(process.cwd(), "electron-builder.yml");
  for (const platform of ["darwin", "linux", "win32"]) {
    const root = platform === "darwin" ? join(project(t), "AgenC.app") : project(t);
    const resources = platform === "darwin" ? join(root, "Contents", "Resources") : join(root, "resources");
    writeAppRecords(join(resources, "app"), appSwitchesRecord(false));
    mkdirSync(dirname(join(resources, PACKED_CATALOG_PATH)), { recursive: true });
    const catalog = JSON.stringify({ codexPlanPaidJobs: false });
    writeFileSync(join(resources, PACKED_CATALOG_PATH), catalog);
    writeFileSync(join(resources, "app/out/main/market-tools.sha256"), createHash("sha256").update(catalog).digest("hex"));
    await packAsar(join(resources, "app"), join(resources, "app.asar"));
    rmSync(join(resources, "app"), { recursive: true });
    const directory = join(resources, "agenc-wallet");
    mkdirSync(directory);
    const bytes = Buffer.from("job room fixture");
    writeFileSync(join(directory, "job-room.mjs"), bytes);
    const program = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const file = join(root, "installer");
    const packager = { platform: { nodeName: platform }, packagerOptions: { prepackaged: root } };
    let completed = 0;
    const build = new Packager({ projectDir: process.cwd() });
    Object.defineProperties(build, { config: { value: config }, appInfo: { value: {} } });
    await build.addPackagerEventHandlers();
    build.onArtifactCreated(() => { completed++; });
    const finish = () => build.emitArtifactBuildCompleted({ packager, file });
    await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1" }, async () => {
      for (const [codexPlanPaidJobs, sha256, failure] of [
        [true, program.sha256, /different|build both again/], [false, "", /does not match/], [false, program.sha256, null],
      ]) {
        writePackedElectron(root, platform, packager);
        writeFileSync(join(directory, "job-room.json"), JSON.stringify({ codexPlanPaidJobs, program: { ...program, sha256 } }));
        writeFileSync(file, "installer fixture");
        if (failure) {
          await assert.rejects(finish(), failure);
          assert.equal(completed, 0);
          assert.throws(() => statSync(file), /ENOENT/);
        } else {
          await finish();
          assert.equal(completed, 1);
          assert.ok(statSync(file).isFile());
        }
      }
      writePackedElectron(root, platform, packager, { ...fuseSettings({ platform }), EnableNodeOptionsEnvironmentVariable: true });
      await assert.rejects(finish(), /EnableNodeOptionsEnvironmentVariable is on, not off/);
      assert.equal(completed, 1);
      assert.throws(() => statSync(file), /ENOENT/);
    });
  }
});

test("artifacts built with the plan off are packaged only for a test build, and never with different switches", () => {
  assert.doesNotThrow(() => assertPackagedPlanSwitch({ app: true, room: true, allow: false }));
  assert.doesNotThrow(() => assertPackagedPlanSwitch({ app: true, allow: false }));
  assert.throws(() => assertPackagedPlanSwitch({ app: false, room: false, allow: false }), /built with AGENC_CODEX_PLAN_PAID_JOBS=0/);
  assert.throws(() => assertPackagedPlanSwitch({ app: false, allow: false }), /the app was built with AGENC_CODEX_PLAN_PAID_JOBS=0/);
  assert.throws(() => assertPackagedPlanSwitch({ room: false, allow: false }), /the job room program was built with AGENC_CODEX_PLAN_PAID_JOBS=0/);
  assert.throws(() => assertPackagedPlanSwitch({ app: true, room: false, allow: false }), /plan on .* and the job room program with it off/);
  assert.doesNotThrow(() => assertPackagedPlanSwitch({ app: false, room: false, allow: true }));
  for (const [app, room] of [[true, false], [false, true]])
    assert.throws(() => assertPackagedPlanSwitch({ app, room, allow: true }), /build both again with the same AGENC_CODEX_PLAN_PAID_JOBS/);
});

test("the Market tools' offline catalog records the switch it was made with, and ships only beside an app with the same one", (t) => {
  assert.equal(catalogPlanPaidJobs(join(project(t, undefined, true), CATALOG_PATH)), true);
  assert.equal(catalogPlanPaidJobs(join(project(t, undefined, false), CATALOG_PATH)), false);
  assert.throws(() => catalogPlanPaidJobs(join(project(t), CATALOG_PATH)), /market-tools\.json is missing/);
  for (const broken of ["{", JSON.stringify({ instructions: "", tools: [] }), JSON.stringify({ codexPlanPaidJobs: "true" })])
    assert.throws(() => catalogPlanPaidJobs(join(project(t, undefined, broken), CATALOG_PATH)), /market-tools\.json/);
  for (const on of [true, false]) assert.doesNotThrow(() => assertCatalogPlanSwitch({ app: on, catalog: on }));
  // The off build's words only in an off build, and the plan offered only where the app takes it.
  assert.throws(() => assertCatalogPlanSwitch({ app: true, catalog: false }), /offline catalog .* made with the ChatGPT plan off for paid jobs and the app with it on/);
  assert.throws(() => assertCatalogPlanSwitch({ app: false, catalog: true }), /made with the ChatGPT plan on for paid jobs and the app with it off: make it again with the same AGENC_CODEX_PLAN_PAID_JOBS/);
});

test("before packing, an app built with the plan off is refused even when packaging runs without the variable", async (t) => {
  const on = project(t, appSwitchesRecord(true), true);
  const off = project(t, appSwitchesRecord(false), false);
  await withEnv({ AGENC_CODEX_PLAN_PAID_JOBS: undefined, AGENC_ALLOW_NON_MAIN_BUILD: undefined }, async () => {
    await assert.rejects(checkPlanSwitch(off), /the app was built with AGENC_CODEX_PLAN_PAID_JOBS=0/);
    await checkPlanSwitch(on);
    // With no app to pack, there is no switch to check.
    await checkPlanSwitch(project(t));
    // An app with no record of its switch is not packed.
    await assert.rejects(checkPlanSwitch(project(t, null, true)), /build-switches\.json is missing/);
    // Nor one whose offline catalog says another switch, or nothing.
    await assert.rejects(checkPlanSwitch(project(t, appSwitchesRecord(true), false)), /offline catalog .* the ChatGPT plan off for paid jobs and the app with it on/);
    await assert.rejects(checkPlanSwitch(project(t, appSwitchesRecord(true))), /market-tools\.json is missing/);
  });
  // What the app was compiled with decides, whatever packaging's own environment says.
  await withEnv({ AGENC_CODEX_PLAN_PAID_JOBS: "0", AGENC_ALLOW_NON_MAIN_BUILD: undefined }, () => checkPlanSwitch(on));
  await withEnv({ AGENC_CODEX_PLAN_PAID_JOBS: "1", AGENC_ALLOW_NON_MAIN_BUILD: undefined }, () =>
    assert.rejects(checkPlanSwitch(off), /the app was built with AGENC_CODEX_PLAN_PAID_JOBS=0/));
  await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1" }, () => checkPlanSwitch(off));
  // A throwaway off build makes its catalog with the same switch: one made for a release is not packed beside it.
  await withEnv({ AGENC_ALLOW_NON_MAIN_BUILD: "1" }, () =>
    assert.rejects(checkPlanSwitch(project(t, appSwitchesRecord(false), true)), /the ChatGPT plan on for paid jobs and the app with it off/));
});
