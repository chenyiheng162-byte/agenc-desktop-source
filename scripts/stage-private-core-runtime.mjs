#!/usr/bin/env node

import { stageWindowsSandbox } from "./stage-windows-sandbox.mjs";
import { assertPinnedCoreSource } from "./private-core-source-identity.mjs";
import { replacePrivateNode } from "./private-core-node.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { verifyPrivateCoreBuildAttestation } from "./attest-private-core-build.mjs";

export const PRIVATE_CORE_DIRECTORY = "agenc-core";
export const PRIVATE_CORE_MANIFEST = "runtime-manifest.json";
export const MAX_RUNTIME_ARCHIVE_BYTES = 256 * 1024 * 1024;

const RUNTIME_PACKAGE = "node_modules/@tetsuo-ai/runtime";
const PACKAGE_REGISTRY = "https://registry.npmjs.org/";
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const NATIVE_FILE = /\.(?:node|dylib|dll|exe|so(?:\.\d+)*)$/i;

function platformSlug(platform) {
  return platform === "win32" ? "win" : platform;
}

function canonicalRelativePath(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    isAbsolute(value) ||
    value.split(/[\\/]/).some((part) => part.length === 0 || part === "." || part === "..")
  ) {
    throw new Error(`${label} must be a canonical relative path`);
  }
  return value;
}

function safeDestination(root, relativePath, label) {
  const destination = resolve(root, relativePath);
  const within = relative(resolve(root), destination);
  if (
    within.length === 0 ||
    within === ".." ||
    within.startsWith(`..${sep}`) ||
    isAbsolute(within)
  ) {
    throw new Error(`${label} escapes the private runtime root`);
  }
  return destination;
}

function requireRegularFile(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing: ${path}`);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error(`${label} must be a plain single-link regular file: ${path}`);
  }
  return realpathSync(path);
}

function requireContainedRegularFile(root, relativePath, label) {
  const destination = safeDestination(root, relativePath, label);
  let cursor = root;
  for (const part of relativePath.split(/[\\/]/)) {
    cursor = join(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error(`${label} traverses a symbolic link`);
  }
  if (!lstatSync(destination).isFile()) throw new Error(`${label} is not a regular file`);
  return destination;
}

export async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function readMetadata(path) {
  const source = readFileSync(requireRegularFile(path, "runtime metadata"), "utf8");
  let metadata;
  try {
    metadata = JSON.parse(source);
  } catch (error) {
    throw new Error("runtime metadata is not valid JSON", { cause: error });
  }
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    typeof metadata.platform !== "string" ||
    typeof metadata.arch !== "string" ||
    typeof metadata.runtimeVersion !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(metadata.runtimeVersion) ||
    typeof metadata.artifact !== "string" ||
    basename(metadata.artifact) !== metadata.artifact ||
    typeof metadata.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(metadata.sha256) ||
    !Number.isSafeInteger(metadata.bytes) ||
    metadata.bytes <= 0 ||
    metadata.bytes > MAX_RUNTIME_ARCHIVE_BYTES ||
    metadata.bins === null ||
    typeof metadata.bins !== "object"
  ) {
    throw new Error("runtime metadata does not satisfy the private Core artifact contract");
  }
  metadata.bins.agenc = canonicalRelativePath(metadata.bins.agenc, "AgenC CLI path");
  metadata.bins.node = canonicalRelativePath(metadata.bins.node, "private Node path");
  if (metadata.bins.nodeLibrary !== undefined) {
    metadata.bins.nodeLibrary = canonicalRelativePath(
      metadata.bins.nodeLibrary,
      "private Node library path",
    );
  }
  return metadata;
}

function readJsonObject(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(requireRegularFile(resolve(path), label), "utf8"));
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

function captureGit(sourceRuntimePath, args, label) {
  const result = spawnSync("/usr/bin/git", ["-C", sourceRuntimePath, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`${label}: ${result.stderr || result.error || "git failed"}`);
  }
  return result.stdout.trim();
}

function readPackageList(path, label) {
  const list = readJsonObject(requireRegularFile(path, label), label);
  if (list.packages === null || typeof list.packages !== "object" || Array.isArray(list.packages)) {
    throw new Error(`${label} must name packages`);
  }
  return list;
}

/** The archive keeps Core's workspace folder `runtime`, and what npm put inside it, in node_modules. */
const stagedPlace = (path) => path.replace(/^runtime(?=\/|$)/, RUNTIME_PACKAGE);
const listedPlace = (path) => path.replace(/^node_modules\/@tetsuo-ai\/runtime(?=\/|$)/, "runtime");

/** Where Node finds `name` for the package at `from`: in the nearest node_modules folder that has it. */
function nearestPackage(has, from, name) {
  for (let folder = from; ; folder = folder.slice(0, Math.max(0, folder.lastIndexOf("node_modules/") - 1))) {
    const path = `${folder}${folder === "" ? "" : "/"}node_modules/${name}`;
    if (has(path)) return path;
    if (folder === "") return undefined;
  }
}

/**
 * The packages the runtime needs by a package list, with all that these need.
 * An optional package that the base's copy asked for and was released without,
 * such as one for another system, stays out.
 */
function neededPackages(packages, base = {}) {
  const names = (entry) =>
    Object.keys({ ...entry?.dependencies, ...entry?.optionalDependencies, ...entry?.peerDependencies });
  const nearest = (list, from, name) => nearestPackage((path) => list[path] !== undefined, from, name);
  const needed = new Set(["runtime"]);
  for (const from of needed) {
    for (const name of names(packages[from])) {
      const path = nearest(packages, from, name);
      if (path === undefined) continue;
      if (names(base[from]).includes(name) && nearest(base, from, name) === undefined) continue;
      needed.add(path);
    }
  }
  needed.delete("runtime");
  return needed;
}

/** The files and folders of one package, without the packages in its own node_modules. */
function packageContents(root, path) {
  const folder = join(root, canonicalRelativePath(path, "private Core package path"));
  if (!existsSync(folder) || realpathSync(folder) !== join(realpathSync(root), path)) {
    throw new Error(`private Core package is missing or behind a link: ${folder}`);
  }
  const contents = [];
  const visit = (directory) => {
    for (const entry of readdirSync(join(folder, directory), { withFileTypes: true })) {
      const name = join(directory, entry.name);
      if (name === "node_modules") continue;
      if (!entry.isDirectory()) requireRegularFile(join(folder, name), "private Core package file");
      contents.push(name);
      if (entry.isDirectory()) visit(name);
    }
  };
  visit("");
  return contents;
}

/**
 * A package can come from the checkout when it is the same plain files on every
 * system and npm checked them there against the lockfile's sha512.
 */
function assertExchangeable({ path, old, entry, checkedOut, staging, repositoryRoot }) {
  const refuse = (reason) => {
    throw new Error(
      `private Core source locks ${path} at ${entry.version ?? "no version"}, the base runtime has ` +
        `${old?.version ?? "no version"}, and ${reason}; a new signed base runtime release is required`,
    );
  };
  if (!String(entry.resolved).startsWith(PACKAGE_REGISTRY) || !SHA512_INTEGRITY.test(entry.integrity)) {
    refuse("it is no registry package with a sha512");
  }
  for (const each of [old, entry]) {
    if (each?.hasInstallScript === true) refuse("it has an install script");
    if ((each?.os ?? each?.cpu ?? each?.libc) !== undefined) refuse("it is made for some systems only");
  }
  if (checkedOut?.version !== entry.version || checkedOut.integrity !== entry.integrity) {
    throw new Error(
      `private Core source has ${path} installed as ${checkedOut?.version ?? "no version"} ` +
        `${checkedOut?.integrity ?? "without integrity"}, its lockfile names ${entry.version} ${entry.integrity}; ` +
        "run npm ci in the checkout",
    );
  }
  const contents = packageContents(repositoryRoot, path);
  const { name, version, scripts } = readJsonObject(
    join(repositoryRoot, path, "package.json"),
    `private Core package ${path}`,
  );
  const expected = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  if (name !== expected || version !== entry.version) {
    throw new Error(
      `private Core source has ${name} ${version} at ${path}, its lockfile names ${expected} ${entry.version}; ` +
        "run npm ci in the checkout",
    );
  }
  if (contents.includes("binding.gyp") || ["preinstall", "install", "postinstall"].some((step) => scripts?.[step])) {
    refuse("it has an install script");
  }
  const native = [...contents, ...(old === undefined ? [] : packageContents(staging, stagedPlace(path)))]
    .find((file) => NATIVE_FILE.test(file));
  if (native !== undefined) refuse(`it holds the native file ${native}`);
}

function copyTree(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    dereference: false,
    force: false,
    errorOnExist: true,
    preserveTimestamps: false,
  });
}

/**
 * Bring the base's packages to what the pinned source's lockfile names. A
 * changed or new one comes from the checkout's own node_modules, one that
 * nothing needs any more goes. Returns the list of both.
 */
function exchangePackages(staging, repositoryRoot, sourcePackage) {
  const listPath = join(staging, "node_modules", ".package-lock.json");
  const list = readPackageList(listPath, "private Core base package list");
  const { packages: installed } = list;
  const { packages: locked } = readPackageList(join(repositoryRoot, "package-lock.json"), "private Core source lockfile");
  for (const field of ["dependencies", "optionalDependencies"]) {
    if (!isDeepStrictEqual(locked.runtime?.[field] ?? {}, sourcePackage[field] ?? {})) {
      throw new Error(`private Core source lockfile names other ${field} than runtime/package.json`);
    }
  }
  const needed = neededPackages(locked, installed);
  const taken = [...needed].filter((path) => installed[path] === undefined ||
    installed[path].version !== locked[path].version || installed[path].integrity !== locked[path].integrity);
  const gone = [...neededPackages(installed)].filter((path) => !needed.has(path));
  if (taken.length === 0 && gone.length === 0) return [];

  if (taken.length > 0) {
    const checkoutList = join(repositoryRoot, "node_modules", ".package-lock.json");
    if (!existsSync(checkoutList)) {
      throw new Error(`private Core source has no installed packages to take ${taken[0]} from; run npm ci in the checkout`);
    }
    const { packages: checkedOut } = readPackageList(checkoutList, "private Core source package list");
    for (const path of taken) {
      assertExchangeable({
        path, old: installed[path], entry: locked[path], checkedOut: checkedOut[path], staging, repositoryRoot,
      });
    }
  }
  const exchanged = [...taken, ...gone].sort().map((path) => ({
    path,
    from: installed[path]?.version ?? null,
    to: needed.has(path) ? locked[path].version : null,
    integrity: needed.has(path) ? locked[path].integrity : null,
  }));

  // A package inside another one's node_modules has its own line in the list,
  // so a folder is emptied and filled without touching what lies in there.
  for (const { path, from } of exchanged) {
    const place = stagedPlace(path);
    for (const name of from === null ? [] : packageContents(staging, place)) {
      rmSync(join(staging, place, name), { recursive: true, force: true });
    }
  }
  for (const path of taken) {
    const place = stagedPlace(path);
    mkdirSync(join(staging, place), { recursive: true, mode: 0o755 });
    for (const name of readdirSync(join(repositoryRoot, path))) {
      if (name !== "node_modules") copyTree(join(repositoryRoot, path, name), join(staging, place, name));
    }
    // The modes of the archive and of a built overlay, whatever the umask of npm ci was.
    for (const name of packageContents(staging, place)) {
      const file = join(staging, place, name);
      chmodSync(file, statSync(file).mode & 0o111 ? 0o755 : 0o644);
    }
  }
  for (const { path } of exchanged) {
    const place = stagedPlace(path);
    const commands = join(staging, place.slice(0, place.lastIndexOf("node_modules/")), "node_modules", ".bin");
    for (const name of existsSync(commands) ? readdirSync(commands) : []) {
      if (!existsSync(join(commands, name))) rmSync(join(commands, name));
    }
    for (const empty of [commands, join(staging, place)]) {
      for (let folder = empty; existsSync(folder) && readdirSync(folder).length === 0; folder = dirname(folder)) {
        rmdirSync(folder);
      }
    }
    if (needed.has(path)) installed[path] = locked[path];
    else delete installed[path];
  }
  installed.runtime = locked.runtime;
  list.packages = Object.fromEntries(
    Object.entries(installed).sort(([left], [right]) => left.localeCompare(right, "en")),
  );
  writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`);
  return exchanged;
}

/** Each package of the staged runtime has to be the one the pinned source's lockfile names. */
function assertLockedPackages(staging, repositoryRoot) {
  const { packages: installed } = readJsonObject(
    join(staging, "node_modules", ".package-lock.json"),
    "private Core base package list",
  );
  const { packages: locked } = readJsonObject(
    join(repositoryRoot, "package-lock.json"),
    "private Core source lockfile",
  );
  if (installed === null || typeof installed !== "object" || locked === null || typeof locked !== "object") {
    throw new Error("private Core package lists must be objects");
  }
  const changed = Object.entries(installed).filter(([path, entry]) =>
    path.includes("node_modules/") && entry.link !== true &&
    (locked[path]?.version !== entry.version || locked[path]?.integrity !== entry.integrity));
  if (changed.length > 0) {
    const [path, entry] = changed[0];
    throw new Error(
      `private Core source locks ${path} at ${locked[path]?.version ?? "no version"}, the base runtime has ` +
        `${entry.version} (${changed.length} in all); a new signed base runtime release is required`,
    );
  }
}

/** Each package on the disk finds every dependency, and where the pinned source's lockfile has it. */
function assertResolvedPackages(staging, repositoryRoot) {
  const { packages: locked } = readPackageList(join(repositoryRoot, "package-lock.json"), "private Core source lockfile");
  const visitPackage = (path) => {
    const { dependencies, optionalDependencies } = readJsonObject(
      join(staging, path, "package.json"),
      `private Core package ${path}`,
    );
    for (const name of Object.keys(dependencies ?? {})) {
      const found = nearestPackage((place) => existsSync(join(staging, place, "package.json")), path, name);
      if (found === undefined && optionalDependencies?.[name] !== undefined) continue;
      const planned = nearestPackage((place) => locked[place] !== undefined, listedPlace(path), name);
      if (found === undefined || listedPlace(found) !== planned) {
        throw new Error(
          `private Core package ${path} needs ${name}: the lockfile has it at ${planned ?? "no place"}, ` +
            `the staged runtime at ${found ?? "no place"}`,
        );
      }
    }
    visitFolder(`${path}/node_modules`);
  };
  const visitFolder = (folder) => {
    if (!existsSync(join(staging, folder))) return;
    for (const name of readdirSync(join(staging, folder))) {
      if (name.startsWith(".")) continue;
      if (!name.startsWith("@")) visitPackage(`${folder}/${name}`);
      else for (const scoped of readdirSync(join(staging, folder, name))) visitPackage(`${folder}/${name}/${scoped}`);
    }
  };
  visitFolder("node_modules");
}

/** Whether a runtime version is the base's or newer, by its three numbers. */
export function runtimeVersionAtLeast(candidate, base) {
  const parts = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
    return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const left = parts(candidate);
  const right = parts(base);
  if (left === undefined || right === undefined) return false;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return true;
}

async function overlayRuntimePackage({
  staging,
  metadata,
  sourceRuntimePath,
  sourcePinPath,
  sourceAttestationPath,
}) {
  const sourcePin = readJsonObject(sourcePinPath, "private Core source pin");
  if (
    sourcePin.schemaVersion !== 1 ||
    sourcePin.repository !== "tetsuo-ai/agenc-core" ||
    typeof sourcePin.runtimeVersion !== "string" ||
    typeof sourcePin.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(sourcePin.sourceCommit)
  ) {
    throw new Error("private Core source pin is invalid");
  }
  // The overlay is Core's own code and it moves faster than the signed runtime
  // archives are published, so the version it carries may be ahead of the base
  // it lies on. It may never be behind: that would quietly ship older code than
  // the archive already contains. Compatibility is not assumed from the
  // version, it is proved below by the packages the source's lockfile names.
  if (!runtimeVersionAtLeast(sourcePin.runtimeVersion, metadata.runtimeVersion)) {
    throw new Error(
      `private Core source pin ${sourcePin.runtimeVersion} is older than the base runtime ` +
        `${metadata.runtimeVersion}`,
    );
  }

  if (sourcePin.sourceTreeSha256 === undefined && metadata.sourceCommit === sourcePin.sourceCommit && sourceRuntimePath === undefined) {
    return { sourceCommit: sourcePin.sourceCommit, overlaid: false };
  }
  if (typeof sourceRuntimePath !== "string" || sourceRuntimePath.length === 0) {
    throw new Error(
      `private Core release ${metadata.sourceCommit ?? "unknown"} is older than the required ` +
        `${sourcePin.sourceCommit}; set AGENC_CORE_RUNTIME_SOURCE_DIR to a clean, built checkout`,
    );
  }

  if (typeof sourceAttestationPath !== "string" || sourceAttestationPath.length === 0) {
    throw new Error(
      "private Core source overlay requires a build attestation generated after the controlled build",
    );
  }

  const sourceRoot = realpathSync(resolve(sourceRuntimePath));
  const sourceCommit = captureGit(sourceRoot, ["rev-parse", "HEAD"], "private Core source commit");
  const repositoryRoot = captureGit(sourceRoot, ["rev-parse", "--show-toplevel"], "private Core repository root");
  assertPinnedCoreSource(repositoryRoot, sourceCommit, sourcePin);
  const dirty = captureGit(
    sourceRoot,
    ["status", "--porcelain=v1", "--untracked-files=no"],
    "private Core source status",
  );
  if (dirty.length > 0) throw new Error("private Core source checkout is dirty");

  const buildAttestation = await verifyPrivateCoreBuildAttestation({
    sourceRuntimePath: sourceRoot,
    sourcePinPath,
    attestationPath: sourceAttestationPath,
  });

  const sourcePackage = readJsonObject(join(sourceRoot, "package.json"), "private Core source package");
  const packageRoot = join(staging, RUNTIME_PACKAGE);
  const basePackage = readJsonObject(join(packageRoot, "package.json"), "private Core base package");
  if (
    sourcePackage.name !== "@tetsuo-ai/runtime" ||
    sourcePackage.version !== sourcePin.runtimeVersion ||
    JSON.stringify(sourcePackage.bin) !== JSON.stringify(basePackage.bin)
  ) {
    throw new Error("private Core source package does not match the signed base runtime contract");
  }
  const exchangedPackages = exchangePackages(staging, repositoryRoot, sourcePackage);
  assertLockedPackages(staging, repositoryRoot);

  for (const required of ["bin", "dist"]) {
    if (!lstatSync(join(sourceRoot, required)).isDirectory()) {
      throw new Error(`private Core source is not built: missing ${required}`);
    }
  }
  for (const name of readdirSync(packageRoot)) {
    if (name !== "node_modules") rmSync(join(packageRoot, name), { recursive: true });
  }
  for (const name of ["bin", "dist", "plugins", "README.md", "package.json"]) {
    const source = join(sourceRoot, name);
    if (!existsSync(source)) {
      if (name === "plugins" || name === "README.md") continue;
      throw new Error(`private Core source package is missing ${name}`);
    }
    copyTree(source, join(packageRoot, name));
  }
  assertResolvedPackages(staging, repositoryRoot);
  return {
    sourceCommit,
    overlaid: true,
    exchangedPackages,
    baseSourceCommit: metadata.sourceCommit,
    runtimeVersion: sourcePin.runtimeVersion,
    baseRuntimeVersion: metadata.runtimeVersion,
    buildAttestation,
  };
}

function trustedTar(platform = process.platform) {
  const candidates = platform === "win32"
    ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")]
    : ["/usr/bin/tar", "/bin/tar"];
  const selected = candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (selected === undefined) throw new Error(`trusted system tar is unavailable on ${platform}`);
  return realpathSync(selected);
}

function validateArchiveEntries(archive, tarPath) {
  const result = spawnSync(tarPath, ["-tzf", archive], {
    encoding: "utf8",
    shell: false,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`could not inspect private Core archive: ${result.stderr || result.error}`);
  }
  const entries = result.stdout.split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) throw new Error("private Core archive is empty");
  for (const entry of entries) {
    const normalized = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    if (
      normalized.length === 0 ||
      isAbsolute(normalized) ||
      normalized.includes("\\") ||
      normalized.split("/").some((part) => part.length === 0 || part === "." || part === "..")
    ) {
      throw new Error(`private Core archive contains an unsafe entry: ${entry}`);
    }
  }
  return entries;
}

function extractArchive(archive, destination) {
  // The archive is a gzip tarball whatever the target; the extractor is the
  // build host's trusted tar, so a Windows runtime can be staged from Linux
  // or macOS the same way a macOS runtime is staged on macOS.
  const tarPath = trustedTar(process.platform);
  validateArchiveEntries(archive, tarPath);
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  const result = spawnSync(tarPath, ["-xzf", archive, "-C", destination], {
    encoding: "utf8",
    shell: false,
    env: process.platform === "win32"
      ? process.env
      : { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
  });
  if (result.status !== 0) {
    throw new Error(`could not extract private Core archive: ${result.stderr || result.error}`);
  }
}

export function selectRuntimeArtifact({ artifactsDirectory, platform, arch, runtimeVersion }) {
  const directory = resolve(artifactsDirectory);
  const candidates = [];
  for (const name of existsSync(directory)
    ? readdirSync(directory)
    : []) {
    if (!name.endsWith(".tar.gz.meta.json")) continue;
    const metadataPath = join(directory, name);
    const metadata = readMetadata(metadataPath);
    if (
      metadata.platform === platformSlug(platform) &&
      metadata.arch === arch &&
      (runtimeVersion === undefined || metadata.runtimeVersion === runtimeVersion)
    ) {
      candidates.push({ metadataPath, metadata });
    }
  }
  if (candidates.length !== 1) {
    throw new Error(
      `expected exactly one private Core artifact for ${platformSlug(platform)}-${arch}` +
        (runtimeVersion === undefined ? "" : ` runtime ${runtimeVersion}`) +
        ` in ${directory}; found ${candidates.length}`,
    );
  }
  const [{ metadataPath, metadata }] = candidates;
  return {
    metadataPath,
    artifactPath: join(directory, metadata.artifact),
    metadata,
  };
}

export async function stagePrivateCoreRuntime({
  artifactPath,
  metadataPath,
  destination,
  expectedPlatform,
  expectedArch,
  sourceRuntimePath,
  sourcePinPath,
  sourceAttestationPath,
  privateNode,
}) {
  const archive = requireRegularFile(resolve(artifactPath), "runtime archive");
  const metadata = readMetadata(resolve(metadataPath));
  if (basename(archive) !== metadata.artifact) {
    throw new Error(`runtime archive name does not match metadata: ${basename(archive)}`);
  }
  if (metadata.platform !== platformSlug(expectedPlatform) || metadata.arch !== expectedArch) {
    throw new Error(
      `runtime artifact targets ${metadata.platform}-${metadata.arch}, ` +
        `not ${platformSlug(expectedPlatform)}-${expectedArch}`,
    );
  }
  const archiveStat = statSync(archive);
  if (archiveStat.size !== metadata.bytes) {
    throw new Error(`runtime archive size mismatch: expected ${metadata.bytes}, got ${archiveStat.size}`);
  }
  const actualSha256 = await sha256File(archive);
  if (actualSha256 !== metadata.sha256) {
    throw new Error(
      `runtime archive checksum mismatch: expected ${metadata.sha256}, got ${actualSha256}`,
    );
  }

  const finalDestination = resolve(destination);
  const parent = dirname(finalDestination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, `.${basename(finalDestination)}.stage-`));
  let manifest;
  try {
    extractArchive(archive, staging);
    let sourceIdentity = {
      sourceCommit: metadata.sourceCommit,
      overlaid: false,
    };
    if (sourcePinPath !== undefined) {
      sourceIdentity = await overlayRuntimePackage({
        staging,
        metadata,
        sourceRuntimePath,
        sourcePinPath,
        sourceAttestationPath,
      });
    }
    const agenc = requireContainedRegularFile(staging, metadata.bins.agenc, "AgenC CLI");
    const node = requireContainedRegularFile(staging, metadata.bins.node, "private Node executable");
    if (metadata.platform !== "win") {
      chmodSync(agenc, 0o755);
      chmodSync(node, 0o755);
    }

    const runtimePackagePath = requireContainedRegularFile(
      staging,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "runtime package manifest",
    );
    const runtimePackage = JSON.parse(readFileSync(runtimePackagePath, "utf8"));
    // After an overlay the staged package is the overlay's, which may be newer
    // than the archive it lies on; the overlay step has already proved it
    // carries the same binaries and finds every package it needs.
    const stagedVersion = sourceIdentity.runtimeVersion ?? metadata.runtimeVersion;
    if (runtimePackage.version !== stagedVersion) {
      throw new Error(
        `runtime package version ${String(runtimePackage.version)} does not match ` +
          `staged version ${stagedVersion}`,
      );
    }
    const nodeIdentityPath = requireContainedRegularFile(
      staging,
      "node_modules/.agenc-node/identity.json",
      "private Node identity",
    );
    const nodeIdentity = JSON.parse(readFileSync(nodeIdentityPath, "utf8"));
    if (
      nodeIdentity.nodeVersion !== metadata.nodeVersion ||
      nodeIdentity.nodeMajor !== metadata.nodeMajor ||
      nodeIdentity.nodeModuleAbi !== String(metadata.nodeModuleAbi)
    ) {
      throw new Error("private Node identity does not match runtime artifact metadata");
    }
    const nodeProgram = privateNode === undefined ? undefined : replacePrivateNode({ staging, metadata, ...privateNode });

    if (metadata.bins.nodeLibrary !== undefined) {
      const nodeLibrary = safeDestination(staging, metadata.bins.nodeLibrary, "Node library path");
      if (!lstatSync(nodeLibrary).isDirectory() || lstatSync(nodeLibrary).isSymbolicLink()) {
        throw new Error("private Node library path is not a plain directory");
      }
    }

    // Do not persist a pre-signing hash for Mach-O files. electron-builder
    // signs private Node and native addons after this hook, which intentionally
    // changes their bytes; the outer app signature seals those files instead.
    const integrityPaths = [
      ...stageWindowsSandbox(staging, metadata),
      metadata.bins.agenc,
      "node_modules/@tetsuo-ai/runtime/package.json",
      "node_modules/@tetsuo-ai/runtime/dist/VERSION",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
      "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
      "node_modules/.agenc-node/identity.json",
    ];
    const integrity = [];
    for (const path of integrityPaths) {
      const absolute = requireContainedRegularFile(staging, path, "integrity target");
      integrity.push({
        path,
        sha256: await sha256File(absolute),
        bytes: statSync(absolute).size,
      });
    }
    manifest = {
      schemaVersion: 1,
      // What the app runs is the overlay when there is one, so that is the
      // version it reports. The archive it lies on is recorded beside it.
      runtimeVersion: sourceIdentity.runtimeVersion ?? metadata.runtimeVersion,
      platform: metadata.platform,
      arch: metadata.arch,
      sha256: metadata.sha256,
      ...(typeof sourceIdentity.sourceCommit === "string"
        ? { sourceCommit: sourceIdentity.sourceCommit }
        : {}),
      ...(sourceIdentity.overlaid === true
        ? {
            sourceOverlay: {
              baseRuntimeVersion: sourceIdentity.baseRuntimeVersion,
              baseSourceCommit: sourceIdentity.baseSourceCommit,
              sourceCommit: sourceIdentity.sourceCommit,
              buildAttestationSha256: sourceIdentity.buildAttestation.attestationSha256,
              inventorySha256: sourceIdentity.buildAttestation.inventorySha256,
              files: sourceIdentity.buildAttestation.fileCount,
              exchangedPackages: sourceIdentity.exchangedPackages,
            },
          }
        : {}),
      ...(nodeProgram === undefined ? {} : { nodeProgram }),
      bins: metadata.bins,
      integrity,
    };
    writeFileSync(join(staging, PRIVATE_CORE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o644,
    });
    writeFileSync(
      join(staging, "artifact-metadata.json"),
      `${JSON.stringify(metadata, null, 2)}\n`,
      { mode: 0o644 },
    );

    // mkdtemp keeps staging private (0700). Installed resources are owned by
    // root, so publish a traversable runtime for the unprivileged desktop user.
    chmodSync(staging, 0o755);
    rmSync(finalDestination, { recursive: true, force: true });
    renameSync(staging, finalDestination);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return { destination: finalDestination, metadata, manifest };
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--") || index + 1 >= argv.length) {
      throw new Error(`invalid argument: ${key}`);
    }
    values[key.slice(2)] = argv[index + 1];
    index += 1;
  }
  return values;
}

async function cli(argv) {
  const values = parseArguments(argv);
  const expectedPlatform = platformSlug(values.platform ?? process.platform);
  const expectedArch = values.arch ?? process.arch;
  const destination = values.destination;
  if (destination === undefined) throw new Error("--destination is required");

  let artifactPath = values.artifact;
  let metadataPath = values.metadata;
  if (artifactPath === undefined || metadataPath === undefined) {
    if (values["artifacts-dir"] === undefined) {
      throw new Error("provide --artifact and --metadata, or --artifacts-dir");
    }
    const selected = selectRuntimeArtifact({
      artifactsDirectory: values["artifacts-dir"],
      platform: expectedPlatform,
      arch: expectedArch,
      runtimeVersion: values.version,
    });
    artifactPath = selected.artifactPath;
    metadataPath = selected.metadataPath;
  }
  const staged = await stagePrivateCoreRuntime({
    artifactPath,
    metadataPath,
    destination,
    expectedPlatform,
    expectedArch,
    sourceRuntimePath: values["source-runtime"],
    sourcePinPath: values["source-pin"],
    sourceAttestationPath: values["source-attestation"],
  });
  const { exchangedPackages = [] } = staged.manifest.sourceOverlay ?? {};
  process.stdout.write(`${JSON.stringify({ ...staged.metadata, exchangedPackages })}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === `file://${resolve(process.argv[1])}`) {
  cli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
