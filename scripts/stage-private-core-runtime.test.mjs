import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  selectRuntimeArtifact,
  stagePrivateCoreRuntime,
} from "./stage-private-core-runtime.mjs";
import { NODE_PIN, nodeDistribution, readNodePin, validateNodePin } from "./private-core-node.mjs";
import { coreSourceTreeSha256 } from "./private-core-source-identity.mjs";
import { createPrivateCoreBuildAttestation } from "./attest-private-core-build.mjs";

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const FIXTURE_PACKAGES = {
  "node_modules/example": { version: "1.0.0", integrity: "sha512-AAAA" },
  "node_modules/example/node_modules/inner": { version: "2.0.0", integrity: "sha512-BBBB", optional: true },
};

const nameOf = (path) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);

/** Each package in a folder of its own, as npm leaves it, with a file named after its version. */
function writePackages(root, packages) {
  for (const [path, { version, dependencies, optionalDependencies, link }] of Object.entries(packages)) {
    if (!path.includes("node_modules/") || link === true) continue;
    const folder = join(root, path.replace(/^runtime\//, "node_modules/@tetsuo-ai/runtime/"));
    mkdirSync(join(folder, "lib"), { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({
      name: nameOf(path), version, dependencies, optionalDependencies,
    }));
    writeFileSync(join(folder, "lib", `${version}.js`), `// ${path}\n`);
    writeFileSync(join(folder, "cli.js"), "#!/usr/bin/env node\n", { mode: 0o755 });
  }
}

function fixture({ packages = FIXTURE_PACKAGES, prepare = () => {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agenc-private-core-test-"));
  const payload = join(root, "payload");
  const runtimeRoot = join(payload, "node_modules", "@tetsuo-ai", "runtime");
  const nodeRoot = join(payload, "node_modules", ".agenc-node");
  mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
  mkdirSync(join(runtimeRoot, "dist", "bin"), { recursive: true });
  mkdirSync(join(nodeRoot, "bin"), { recursive: true });
  writeFileSync(join(runtimeRoot, "bin", "agenc"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(runtimeRoot, "dist", "bin", "agenc.js"), "import './agenc-main.js';\n");
  writeFileSync(join(runtimeRoot, "dist", "bin", "agenc-main.js"), "export {};\n");
  writeFileSync(join(runtimeRoot, "dist", "VERSION"), `${JSON.stringify({
    commit: "76811dd598b1d6ccbcd17ad9492eaa68d3f8db48",
    shortCommit: "76811dd598b1",
    buildTime: "2026-01-01T00:00:00.000Z",
    runtimeVersion: "0.17.0",
  })}\n`);
  writeFileSync(
    join(runtimeRoot, "package.json"),
    `${JSON.stringify({ name: "@tetsuo-ai/runtime", version: "0.17.0", dependencies: packages.runtime?.dependencies })}\n`,
  );
  writePackages(payload, packages);
  writeFileSync(join(payload, "node_modules", ".package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "node_modules/@tetsuo-ai/runtime": { resolved: "runtime", link: true },
      runtime: { name: "@tetsuo-ai/runtime", version: "0.17.0" },
      ...packages,
    },
  })}\n`);
  writeFileSync(join(nodeRoot, "bin", "node"), "fixture-private-node\n", { mode: 0o755 });
  chmodSync(join(nodeRoot, "bin", "node"), 0o755);
  writeFileSync(
    join(nodeRoot, "identity.json"),
    `${JSON.stringify({ nodeVersion: "v26.5.0", nodeMajor: 26, nodeModuleAbi: "147" })}\n`,
  );
  prepare(payload);
  const artifactName = "agenc-runtime-0.17.0-darwin-arm64-node26-abi147.tar.gz";
  const artifactPath = join(root, artifactName);
  const tar = spawnSync("/usr/bin/tar", ["-czf", artifactPath, "-C", payload, "node_modules"], {
    encoding: "utf8",
  });
  assert.equal(tar.status, 0, tar.stderr);
  const metadata = {
    platform: "darwin",
    arch: "arm64",
    runtimeVersion: "0.17.0",
    artifact: artifactName,
    sha256: sha256(artifactPath),
    bytes: statSync(artifactPath).size,
    sourceCommit: "76811dd598b1d6ccbcd17ad9492eaa68d3f8db48",
    nodeVersion: "v26.5.0",
    nodeMajor: 26,
    nodeModuleAbi: "147",
    bins: {
      agenc: "node_modules/@tetsuo-ai/runtime/bin/agenc",
      node: "node_modules/.agenc-node/bin/node",
    },
  };
  const metadataPath = `${artifactPath}.meta.json`;
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
  return { root, artifactPath, metadataPath, metadata };
}

async function sourceOverlayFixture(root, {
  dirty = false,
  tamperIgnoredDist = false,
  packages = FIXTURE_PACKAGES,
  dependencies = packages.runtime?.dependencies,
} = {}) {
  const repository = join(root, "source");
  const runtime = join(repository, "runtime");
  mkdirSync(join(runtime, "bin"), { recursive: true });
  mkdirSync(join(runtime, "dist", "bin"), { recursive: true });
  writeFileSync(join(runtime, "bin", "agenc"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(runtime, "dist", "bin", "agenc.js"), "import './agenc-main.js';\n");
  writeFileSync(join(runtime, "dist", "bin", "agenc-main.js"), "export const overlay = true;\n");
  writeFileSync(
    join(runtime, "package.json"),
    `${JSON.stringify({ name: "@tetsuo-ai/runtime", version: "0.17.0", dependencies })}\n`,
  );
  writeFileSync(join(repository, ".gitignore"), "node_modules/\nruntime/dist/\n");
  writeFileSync(join(repository, "package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: { "": { name: "agenc-core" }, ...packages },
  })}\n`);
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "packaging-test@agenc.invalid"],
    ["config", "user.name", "AgenC packaging test"],
    ["add", ".gitignore", "package-lock.json", "runtime/bin", "runtime/package.json"],
    ["commit", "-qm", "fixture"],
  ]) {
    const result = spawnSync("/usr/bin/git", ["-C", repository, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const revision = spawnSync("/usr/bin/git", ["-C", repository, "rev-parse", "HEAD"], {
    encoding: "utf8",
  });
  assert.equal(revision.status, 0, revision.stderr);
  const sourceCommit = revision.stdout.trim();
  writeFileSync(join(runtime, "dist", "VERSION"), `${JSON.stringify({
    commit: sourceCommit,
    shortCommit: sourceCommit.slice(0, 12),
    buildTime: "2026-01-02T00:00:00.000Z",
    runtimeVersion: "0.17.0",
  })}\n`);
  const sourcePinPath = join(root, "private-core-source.json");
  writeFileSync(sourcePinPath, `${JSON.stringify({
    schemaVersion: 1,
    repository: "tetsuo-ai/agenc-core",
    sourceCommit,
    runtimeVersion: "0.17.0",
  })}\n`);
  const sourceAttestationPath = join(root, "private-core-source-attestation.json");
  await createPrivateCoreBuildAttestation({
    sourceRuntimePath: runtime,
    sourcePinPath,
    outputPath: sourceAttestationPath,
  });
  if (dirty) {
    writeFileSync(join(runtime, "bin", "agenc"), "#!/usr/bin/env node\n// dirty tracked source\n");
  }
  if (tamperIgnoredDist) {
    writeFileSync(join(runtime, "dist", "bin", "agenc-main.js"), "export const tampered = true;\n");
  }
  return { repository, runtime, sourceCommit, sourcePinPath, sourceAttestationPath };
}

test("selects and stages the exact platform artifact with integrity metadata", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const selected = selectRuntimeArtifact({
    artifactsDirectory: value.root,
    platform: "darwin",
    arch: "arm64",
    runtimeVersion: "0.17.0",
  });
  assert.equal(selected.artifactPath, value.artifactPath);
  const destination = join(value.root, "staged");
  await stagePrivateCoreRuntime({
    artifactPath: selected.artifactPath,
    metadataPath: selected.metadataPath,
    destination,
    expectedPlatform: "darwin",
    expectedArch: "arm64",
  });
  const manifest = JSON.parse(readFileSync(join(destination, "runtime-manifest.json"), "utf8"));
  assert.equal(statSync(destination).mode & 0o777, 0o755,
    "installed runtime must remain readable and traversable after root owns it");
  assert.equal(manifest.runtimeVersion, "0.17.0");
  assert.equal(manifest.sourceCommit, value.metadata.sourceCommit);
  assert.deepEqual(
    manifest.integrity.map((entry) => entry.path),
    [
      value.metadata.bins.agenc,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "node_modules/@tetsuo-ai/runtime/dist/VERSION",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
      "node_modules/.agenc-node/identity.json",
    ],
  );
});

const NEW_NODE = "v26.15.1";

/** A folder as in the official Node archive, packed, and the pin that names it. */
function pinnedNode(root, { version = NEW_NODE, abi = "147", program = "official-node\n" } = {}) {
  const folder = `node-${version}-darwin-arm64`;
  mkdirSync(join(root, folder, "bin"), { recursive: true });
  writeFileSync(join(root, folder, "bin", "node"), program, { mode: 0o755 });
  writeFileSync(join(root, folder, "LICENSE"), "official license\n");
  writeFileSync(join(root, folder, "CHANGELOG.md"), "not for the app\n");
  const archivePath = join(root, `${folder}.tar.gz`);
  const packed = spawnSync("/usr/bin/tar", ["-czf", archivePath, "-C", root, folder], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  return {
    archivePath,
    pin: {
      schemaVersion: 1, nodeVersion: version, nodeMajor: 26, nodeModuleAbi: abi, nodeApiVersion: "10",
      distributions: { "darwin-arm64": { sha256: sha256(archivePath), bytes: statSync(archivePath).size } },
    },
  };
}

const withNodeFiles = (payload) => {
  const node = join(payload, "node_modules", ".agenc-node");
  mkdirSync(join(node, "lib"));
  writeFileSync(join(node, "lib", "libatomic.so.1"), "library\n");
  writeFileSync(join(node, "LICENSE"), "older license\n");
  writeFileSync(join(node, "identity.json"), `${JSON.stringify({
    schemaVersion: 1, nodeVersion: "v26.5.0", nodeMajor: 26, nodeModuleAbi: "147", nodeApiVersion: "10",
    executable: "bin/node", executableSha256: "0".repeat(64), executableBytes: 1,
    license: "LICENSE", licenseSha256: "0".repeat(64), licenseBytes: 1,
    libatomic: "lib/libatomic.so.1", libatomicSha256: "1".repeat(64), libatomicBytes: 8,
  })}\n`);
};

test("the app gets the pinned Node program with its license and identity", async (context) => {
  const value = fixture({ prepare: withNodeFiles });
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const destination = join(value.root, "staged");
  const { pin, archivePath } = pinnedNode(value.root);
  await stagePrivateCoreRuntime({
    artifactPath: value.artifactPath, metadataPath: value.metadataPath, destination,
    expectedPlatform: "darwin", expectedArch: "arm64", privateNode: { pin, archivePath },
  });
  const node = join(destination, "node_modules", ".agenc-node");
  assert.equal(readFileSync(join(node, "bin", "node"), "utf8"), "official-node\n");
  assert.equal(statSync(join(node, "bin", "node")).mode & 0o777, 0o755);
  assert.equal(readFileSync(join(node, "LICENSE"), "utf8"), "official license\n");
  assert.equal(readFileSync(join(node, "lib", "libatomic.so.1"), "utf8"), "library\n");
  assert.deepEqual(readdirSync(node).sort(), ["LICENSE", "bin", "identity.json", "lib"]);
  assert.deepEqual(JSON.parse(readFileSync(join(node, "identity.json"), "utf8")), {
    schemaVersion: 1, nodeVersion: NEW_NODE, nodeMajor: 26, nodeModuleAbi: "147", nodeApiVersion: "10",
    executable: "bin/node", executableSha256: sha256(join(node, "bin", "node")), executableBytes: 14,
    license: "LICENSE", licenseSha256: sha256(join(node, "LICENSE")), licenseBytes: 17,
    libatomic: "lib/libatomic.so.1", libatomicSha256: "1".repeat(64), libatomicBytes: 8,
  });
  const manifest = JSON.parse(readFileSync(join(destination, "runtime-manifest.json"), "utf8"));
  assert.deepEqual(manifest.nodeProgram, {
    nodeVersion: NEW_NODE, archiveSha256: pin.distributions["darwin-arm64"].sha256, replacedVersion: "v26.5.0",
  });
  assert.equal(manifest.integrity.find(({ path }) => path.endsWith("identity.json")).sha256, sha256(join(node, "identity.json")));
});

for (const [name, change, expected] of [
  ["an archive with other bytes", ({ archivePath }) => writeFileSync(archivePath, "x", { flag: "a" }), /not the pinned official archive/],
  ["a Node with another module interface", ({ pin }) => { pin.nodeModuleAbi = "148"; }, /module version 147, the pinned Node has 148/],
  ["a target without a pin", ({ pin }) => { pin.distributions = {}; }, /no Node v26\.15\.1 for darwin-arm64/],
  ["a pin older than the archive", ({ pin }) => { pin.nodeVersion = "v26.4.9"; }, /already has Node v26\.5\.0, newer than the pinned v26\.4\.9/],
]) {
  test(`does not stage ${name}`, async (context) => {
    const value = fixture({ prepare: withNodeFiles });
    context.after(() => rmSync(value.root, { recursive: true, force: true }));
    const privateNode = pinnedNode(value.root);
    change(privateNode);
    const destination = join(value.root, "staged");
    await assert.rejects(stagePrivateCoreRuntime({
      artifactPath: value.artifactPath, metadataPath: value.metadataPath, destination,
      expectedPlatform: "darwin", expectedArch: "arm64", privateNode,
    }), expected);
    assert.equal(existsSync(destination), false);
  });
}

test("the checked-in Node pin names the official archives of the apps we build", () => {
  const pin = readNodePin(fileURLToPath(new URL(`../${NODE_PIN}`, import.meta.url)));
  for (const [platform, arch] of [["linux", "x64"], ["darwin", "arm64"]]) {
    const { file, url } = nodeDistribution(pin, platform, arch);
    assert.equal(url, `https://nodejs.org/dist/${pin.nodeVersion}/node-${pin.nodeVersion}-${platform}-${arch}.tar.gz`);
    assert.equal(url.endsWith(file), true);
  }
  assert.throws(() => nodeDistribution(pin, "win", "x64"), /for win-x64/);
  assert.throws(() => validateNodePin({ ...pin, nodeMajor: 24 }), /pin of Core's Node program is invalid/);
});

test("rejects an archive whose bytes do not match signed metadata", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  writeFileSync(value.artifactPath, "tampered\n", { flag: "a" });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
    }),
    /size mismatch/,
  );
});

test("rejects a runtime built for a different architecture", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "x64",
    }),
    /not darwin-x64/,
  );
});

test("overlays an attested runtime built from the exact pinned Core commit", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  const destination = join(value.root, "staged");
  await stagePrivateCoreRuntime({
    artifactPath: value.artifactPath,
    metadataPath: value.metadataPath,
    destination,
    expectedPlatform: "darwin",
    expectedArch: "arm64",
    sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath,
    sourceAttestationPath: source.sourceAttestationPath,
  });

  const manifest = JSON.parse(readFileSync(join(destination, "runtime-manifest.json"), "utf8"));
  assert.equal(manifest.sourceCommit, source.sourceCommit);
  assert.deepEqual(manifest.sourceOverlay, {
    baseRuntimeVersion: value.metadata.runtimeVersion,
    baseSourceCommit: value.metadata.sourceCommit,
    sourceCommit: source.sourceCommit,
    buildAttestationSha256: manifest.sourceOverlay.buildAttestationSha256,
    inventorySha256: manifest.sourceOverlay.inventorySha256,
    files: manifest.sourceOverlay.files,
    exchangedPackages: [],
  });
  assert.match(manifest.sourceOverlay.buildAttestationSha256, /^[0-9a-f]{64}$/);
  assert.match(manifest.sourceOverlay.inventorySha256, /^[0-9a-f]{64}$/);
  assert.ok(manifest.sourceOverlay.files >= 5);
  assert.match(
    readFileSync(
      join(destination, "node_modules", "@tetsuo-ai", "runtime", "dist", "bin", "agenc-main.js"),
      "utf8",
    ),
    /overlay = true/,
  );
});

for (const [name, packages, message] of [
  ["another version", { "node_modules/example": { version: "1.0.1", integrity: "sha512-CCCC" } },
    /locks node_modules\/example at 1\.0\.1, the base runtime has 1\.0\.0 \(1 in all\); a new signed base runtime release is required/],
  ["other bytes of the same version", { "node_modules/example": { version: "1.0.0", integrity: "sha512-CCCC" } },
    /locks node_modules\/example at 1\.0\.0/],
  ["no copy", { "node_modules/example/node_modules/inner": undefined },
    /locks node_modules\/example\/node_modules\/inner at no version, the base runtime has 2\.0\.0/],
]) {
  test(`rejects a source whose lockfile names ${name} of a package in the archive`, async (context) => {
    const value = fixture();
    context.after(() => rmSync(value.root, { recursive: true, force: true }));
    const source = await sourceOverlayFixture(value.root, { packages: { ...FIXTURE_PACKAGES, ...packages } });
    await assert.rejects(stagePrivateCoreRuntime({
      artifactPath: value.artifactPath, metadataPath: value.metadataPath,
      destination: join(value.root, "staged"), expectedPlatform: "darwin", expectedArch: "arm64",
      sourceRuntimePath: source.runtime, sourcePinPath: source.sourcePinPath,
      sourceAttestationPath: source.sourceAttestationPath,
    }), message);
  });
}

test("accepts a source whose lockfile adds only packages the archive does not install", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root, {
    packages: { ...FIXTURE_PACKAGES, "node_modules/test-tool": { version: "3.0.0", integrity: "sha512-DDDD", dev: true } },
  });
  const staged = await stagePrivateCoreRuntime({
    artifactPath: value.artifactPath, metadataPath: value.metadataPath,
    destination: join(value.root, "staged"), expectedPlatform: "darwin", expectedArch: "arm64",
    sourceRuntimePath: source.runtime, sourcePinPath: source.sourcePinPath,
    sourceAttestationPath: source.sourceAttestationPath,
  });
  assert.equal(staged.manifest.sourceCommit, source.sourceCommit);
});

const packed = (path, version, more = {}) => ({
  version,
  resolved: `https://registry.npmjs.org/${nameOf(path)}/-/${nameOf(path).split("/").at(-1)}-${version}.tgz`,
  integrity: `sha512-${createHash("sha512").update(`${path} ${version}`).digest("base64")}`,
  ...more,
});
const packageList = (entries) =>
  Object.fromEntries(entries.map(([path, version, more]) => [path, packed(path, version, more)]));

const BASE_PACKAGES = {
  runtime: { name: "@tetsuo-ai/runtime", version: "0.17.0", dependencies: { example: "^1.0.0", steady: "^1.0.0" } },
  ...packageList([
    ["node_modules/example", "1.0.0", { dependencies: { inner: "^2.0.0", leaving: "^1.0.0" } }],
    ["node_modules/example/node_modules/inner", "2.0.0"],
    ["node_modules/leaving", "1.0.0", { dependencies: { last: "^1.0.0" }, bin: { leaving: "cli.js" } }],
    ["node_modules/leaving/node_modules/last", "1.0.0"],
    ["node_modules/steady", "1.0.0", { optionalDependencies: { "other-system": "1.0.0" }, bin: { steady: "cli.js" } }],
  ]),
};
const LOCKED_PACKAGES = {
  runtime: {
    name: "@tetsuo-ai/runtime",
    version: "0.17.0",
    dependencies: { "@scope/direct": "^1.0.0", example: "^1.1.0", own: "^1.0.0", steady: "^1.0.0" },
  },
  ...packageList([
    ["node_modules/@scope/direct", "1.0.0"],
    ["node_modules/arriving", "1.0.0", { dependencies: { deeper: "^1.0.0" } }],
    ["node_modules/arriving/node_modules/deeper", "1.0.0"],
    ["node_modules/example", "1.1.0", { dependencies: { arriving: "^1.0.0", inner: "^2.0.0" } }],
    ["node_modules/example/node_modules/inner", "2.0.0"],
    ["node_modules/other-system", "1.0.0", { optional: true, os: ["other"], dependencies: { "other-part": "^1.0.0" } }],
    ["node_modules/other-part", "1.0.0", { optional: true }],
    ["node_modules/own", "9.0.0", { dev: true }],
    ["node_modules/steady", "1.0.0", { optionalDependencies: { "other-system": "1.0.0" }, bin: { steady: "cli.js" } }],
    ["runtime/node_modules/own", "1.0.0"],
  ]),
};

/** A base with BASE_PACKAGES and a checkout that npm installed from LOCKED_PACKAGES. */
async function exchangeFixture(context, {
  base = {}, locked = {}, dependencies, prepareBase = () => {}, prepareCheckout = () => {},
} = {}) {
  const value = fixture({
    packages: { ...BASE_PACKAGES, ...base },
    prepare(payload) {
      mkdirSync(join(payload, "node_modules", ".bin"));
      for (const name of ["leaving", "steady"]) {
        symlinkSync(`../${name}/cli.js`, join(payload, "node_modules", ".bin", name));
      }
      prepareBase(join(payload, "node_modules"));
    },
  });
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const packages = { ...LOCKED_PACKAGES, ...locked };
  const source = await sourceOverlayFixture(value.root, { packages, dependencies });
  const { "runtime/node_modules/own": own, ...hoisted } = LOCKED_PACKAGES;
  writePackages(source.repository, hoisted);
  writePackages(source.runtime, { "node_modules/own": own });
  const list = join(source.repository, "node_modules", ".package-lock.json");
  writeFileSync(list, JSON.stringify({ lockfileVersion: 3, packages: { ...packages, ...LOCKED_PACKAGES } }));
  prepareCheckout(join(source.repository, "node_modules"), list);
  const destination = join(value.root, "staged");
  return {
    destination,
    root: value.root,
    repository: source.repository,
    stage: () => stagePrivateCoreRuntime({
      artifactPath: value.artifactPath, metadataPath: value.metadataPath, destination,
      expectedPlatform: "darwin", expectedArch: "arm64", sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath, sourceAttestationPath: source.sourceAttestationPath,
    }),
    arguments: [
      "--artifact", value.artifactPath, "--metadata", value.metadataPath, "--destination", destination,
      "--platform", "darwin", "--arch", "arm64", "--source-runtime", source.runtime,
      "--source-pin", source.sourcePinPath, "--source-attestation", source.sourceAttestationPath,
    ],
  };
}

const EXCHANGED = [
  ["node_modules/@scope/direct", null, "1.0.0"],
  ["node_modules/arriving", null, "1.0.0"],
  ["node_modules/arriving/node_modules/deeper", null, "1.0.0"],
  ["node_modules/example", "1.0.0", "1.1.0"],
  ["node_modules/leaving", "1.0.0", null],
  ["node_modules/leaving/node_modules/last", "1.0.0", null],
  ["runtime/node_modules/own", null, "1.0.0"],
].map(([path, from, to]) => ({ path, from, to, integrity: to === null ? null : LOCKED_PACKAGES[path].integrity }));

test("takes the packages the pinned lockfile changed from the checkout and leaves out what nothing needs", async (context) => {
  const value = await exchangeFixture(context, {
    prepareCheckout(modules) {
      chmodSync(join(modules, "example", "package.json"), 0o660);
      chmodSync(join(modules, "example", "cli.js"), 0o770);
      chmodSync(join(modules, "example", "lib"), 0o770);
      mkdirSync(join(modules, "example", "node_modules", "unlisted"), { recursive: true });
      writeFileSync(join(modules, "example", "node_modules", "unlisted", "index.js"), "");
    },
  });
  const { manifest } = await value.stage();
  assert.deepEqual(manifest.sourceOverlay.exchangedPackages, EXCHANGED);
  assert.deepEqual(JSON.parse(readFileSync(join(value.destination, "runtime-manifest.json"))), manifest);

  const modules = join(value.destination, "node_modules");
  const onDisk = readdirSync(modules, { recursive: true })
    .filter((path) => path.endsWith("/package.json"))
    .map((path) => [dirname(path), JSON.parse(readFileSync(join(modules, path), "utf8")).version]);
  assert.deepEqual(Object.fromEntries(onDisk), {
    "@scope/direct": "1.0.0",
    "@tetsuo-ai/runtime": "0.17.0",
    "@tetsuo-ai/runtime/node_modules/own": "1.0.0",
    arriving: "1.0.0",
    "arriving/node_modules/deeper": "1.0.0",
    example: "1.1.0",
    "example/node_modules/inner": "2.0.0",
    steady: "1.0.0",
  });
  assert.deepEqual(readdirSync(join(modules, "example")).sort(), ["cli.js", "lib", "node_modules", "package.json"]);
  assert.deepEqual(readdirSync(join(modules, "example", "lib")), ["1.1.0.js"], "nothing of the old version stays");
  assert.deepEqual(readdirSync(join(modules, "example", "node_modules")), ["inner"]);
  assert.equal(existsSync(join(modules, "leaving")), false);
  assert.deepEqual(readdirSync(join(modules, ".bin")), ["steady"], "the command of a package that left goes with it");
  for (const [path, mode] of [["package.json", 0o644], ["cli.js", 0o755], ["lib", 0o755]]) {
    assert.equal(statSync(join(modules, "example", path)).mode & 0o777, mode, path);
  }

  const { packages } = JSON.parse(readFileSync(join(modules, ".package-lock.json"), "utf8"));
  const expected = { "node_modules/@tetsuo-ai/runtime": { resolved: "runtime", link: true }, ...LOCKED_PACKAGES };
  for (const absent of ["other-system", "other-part", "own"]) delete expected[`node_modules/${absent}`];
  assert.deepEqual(packages, expected);
  assert.deepEqual(Object.keys(packages), Object.keys(packages).sort((left, right) => left.localeCompare(right, "en")));
});

test("the staging command prints what it exchanged", async (context) => {
  const value = await exchangeFixture(context);
  const script = fileURLToPath(new URL("./stage-private-core-runtime.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, ...value.arguments], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).exchangedPackages, EXCHANGED);
  assert.match(
    readFileSync(new URL("./electron-builder-after-pack.cjs", import.meta.url), "utf8"),
    /of staged\.manifest\?\.sourceOverlay\?\.exchangedPackages/,
    "and so does the packaging log",
  );
});

const example = "node_modules/example";
const withLocked = (more) => ({ locked: { [example]: { ...LOCKED_PACKAGES[example], ...more } } });
const withBase = (more) => ({ base: { [example]: { ...BASE_PACKAGES[example], ...more } } });
const withManifest = (change) => ({
  prepareCheckout(modules) {
    const path = join(modules, "example", "package.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...change }));
  },
});
const withList = (more) => ({
  prepareCheckout(modules, list) {
    const { packages } = JSON.parse(readFileSync(list, "utf8"));
    writeFileSync(list, JSON.stringify({ packages: { ...packages, [example]: { ...packages[example], ...more } } }));
  },
});
const oneByte = LOCKED_PACKAGES[example].integrity.replace(/^sha512-./, (start) => `sha512-${start.endsWith("A") ? "B" : "A"}`);
const newBase = (reason) => new RegExp(
  `locks node_modules/example at 1\\.1\\.0, the base runtime has 1\\.0\\.0, and ${reason}; a new signed base runtime release is required$`,
);
for (const [name, options, message] of [
  ["with an install script", withLocked({ hasInstallScript: true }), newBase("it has an install script")],
  ["whose old version had an install script", withBase({ hasInstallScript: true }), newBase("it has an install script")],
  ["whose own manifest has an install script", withManifest({ scripts: { postinstall: "node x.js" } }), newBase("it has an install script")],
  ["that npm builds", { prepareCheckout: (modules) => writeFileSync(join(modules, "example", "binding.gyp"), "{}") },
    newBase("it has an install script")],
  ["for one operating system", withLocked({ os: ["darwin"] }), newBase("it is made for some systems only")],
  ["for one processor", withLocked({ cpu: ["arm64"] }), newBase("it is made for some systems only")],
  ["whose old version was for one C library", withBase({ libc: ["glibc"] }), newBase("it is made for some systems only")],
  ["from another registry", withLocked({ resolved: "https://registry.example.invalid/example-1.1.0.tgz" }), newBase("it is no registry package with a sha512")],
  ["without a sha512", withLocked({ integrity: "sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=" }), newBase("it is no registry package with a sha512")],
  ["with a native file", { prepareCheckout: (modules) => writeFileSync(join(modules, "example", "lib", "addon.node"), "") },
    newBase("it holds the native file lib/addon\\.node")],
  ["whose old version had a native file", { prepareBase: (modules) => writeFileSync(join(modules, "example", "libx.so.1"), "") },
    newBase("it holds the native file libx\\.so\\.1")],
  ["whose lock entry has one other byte", withLocked({ integrity: oneByte }), /example installed as 1\.1\.0 sha512-.*, its lockfile names 1\.1\.0 sha512-.*run npm ci in the checkout$/],
  ["that npm installed in another version", withList({ version: "1.2.0" }), /example installed as 1\.2\.0 .*run npm ci in the checkout$/],
  ["whose files are of another version", withManifest({ version: "1.2.0" }), /has example 1\.2\.0 at node_modules\/example, its lockfile names example 1\.1\.0/],
  ["whose files are of another package", withManifest({ name: "other" }), /has other 1\.1\.0 at node_modules\/example, its lockfile names example 1\.1\.0/],
  ["with a link inside", { prepareCheckout: (modules) => symlinkSync("cli.js", join(modules, "example", "link.js")) },
    /must be a plain single-link regular file/],
  ["with a file of two names", { prepareCheckout: (modules) => linkSync(join(modules, "example", "cli.js"), join(modules, "second")) },
    /must be a plain single-link regular file/],
  ["behind a link", {
    prepareCheckout(modules) {
      renameSync(join(modules, "example"), join(modules, "moved"));
      symlinkSync("moved", join(modules, "example"));
    },
  }, /private Core package is missing or behind a link/],
  ["the checkout did not install", { prepareCheckout: (modules) => rmSync(modules, { recursive: true }) },
    /has no installed packages to take node_modules\/.* from; run npm ci in the checkout$/],
]) {
  test(`does not take a package ${name}`, async (context) => {
    const value = await exchangeFixture(context, options);
    await assert.rejects(value.stage(), message);
    assert.equal(existsSync(value.destination), false);
  });
}

for (const [name, options, message] of [
  ["finds nowhere", withManifest({ dependencies: { inner: "^2.0.0", nowhere: "^1.0.0" } }),
    /node_modules\/example needs nowhere: the lockfile has it at no place, the staged runtime at no place$/],
  ["finds in another place than the lockfile has it", {
    ...withManifest({ dependencies: { inner: "^2.0.0", steady: "^2.0.0" } }),
    locked: packageList([["node_modules/example/node_modules/steady", "2.0.0", { dev: true }]]),
  }, /needs steady: the lockfile has it at node_modules\/example\/node_modules\/steady, the staged runtime at node_modules\/steady$/],
]) {
  test(`rejects a runtime with a dependency that a package ${name}`, async (context) => {
    await assert.rejects((await exchangeFixture(context, options)).stage(), message);
  });
}

test("rejects a source whose lockfile was not written for its runtime package", async (context) => {
  const value = await exchangeFixture(context, { dependencies: { example: "^2.0.0", steady: "^1.0.0" } });
  await assert.rejects(value.stage(), /lockfile names other dependencies than runtime\/package\.json/);
});

test("fails closed when a newer pinned Core has not been supplied", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourcePinPath: source.sourcePinPath,
    }),
    /set AGENC_CORE_RUNTIME_SOURCE_DIR/,
  );
});

test("rejects a source overlay without a post-build attestation", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
    }),
    /requires a build attestation/,
  );
});

test("rejects ignored Core build output changed after attestation", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root, { tamperIgnoredDist: true });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
      sourceAttestationPath: source.sourceAttestationPath,
    }),
    /build output changed after attestation/,
  );
});

test("rejects a dirty Core source checkout", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root, { dirty: true });
  await assert.rejects(
    stagePrivateCoreRuntime({
      artifactPath: value.artifactPath,
      metadataPath: value.metadataPath,
      destination: join(value.root, "staged"),
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      sourceRuntimePath: source.runtime,
      sourcePinPath: source.sourcePinPath,
      sourceAttestationPath: source.sourceAttestationPath,
    }),
    /source checkout is dirty/,
  );
});


test("pins combined source content while attesting its real commit", async (context) => {
  const value = fixture();
  context.after(() => rmSync(value.root, { recursive: true, force: true }));
  const source = await sourceOverlayFixture(value.root);
  const pin = JSON.parse(readFileSync(source.sourcePinPath, "utf8"));
  pin.sourceTreeSha256 = coreSourceTreeSha256(join(source.runtime, ".."));
  pin.sourceCommit = "f".repeat(40);
  writeFileSync(source.sourcePinPath, JSON.stringify(pin));
  const result = await createPrivateCoreBuildAttestation({ sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, outputPath: source.sourceAttestationPath });
  assert.equal(result.attestation.sourceCommit, source.sourceCommit);
  const destination = join(value.root, "snapshot-staged");
  await stagePrivateCoreRuntime({ artifactPath: value.artifactPath, metadataPath: value.metadataPath,
    destination, expectedPlatform: "darwin", expectedArch: "arm64", sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, sourceAttestationPath: source.sourceAttestationPath });
  assert.equal(JSON.parse(readFileSync(join(destination, "runtime-manifest.json"))).sourceCommit, source.sourceCommit);
  pin.sourceTreeSha256 = "0".repeat(64);
  writeFileSync(source.sourcePinPath, JSON.stringify(pin));
  await assert.rejects(createPrivateCoreBuildAttestation({ sourceRuntimePath: source.runtime,
    sourcePinPath: source.sourcePinPath, outputPath: source.sourceAttestationPath }), /source tree differs/);
});
