// The Node program Core runs on inside the app. The published Core archive carries one. The official build
// pinned in packaging/private-core-node.json takes its place, so a Node update does not wait for a Core release.

import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const NODE_PIN = "packaging/private-core-node.json";
const NODE_FOLDER = "node_modules/.agenc-node";

export function validateNodePin(pin) {
  const major = /^v(\d+)\.\d+\.\d+$/.exec(pin?.nodeVersion ?? "")?.[1];
  if (
    pin?.schemaVersion !== 1 ||
    major === undefined ||
    pin.nodeMajor !== Number(major) ||
    !/^\d+$/.test(pin.nodeModuleAbi ?? "") ||
    !/^\d+$/.test(pin.nodeApiVersion ?? "") ||
    pin.distributions === null ||
    typeof pin.distributions !== "object" ||
    Object.entries(pin.distributions).some(([target, { sha256, bytes }]) =>
      !/^(?:darwin|linux)-(?:arm64|x64)$/.test(target) ||
      !/^[0-9a-f]{64}$/.test(sha256 ?? "") ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 128 * 1024 * 1024)
  ) throw new Error("the pin of Core's Node program is invalid");
  return pin;
}

export const readNodePin = (path) => validateNodePin(JSON.parse(readFileSync(path, "utf8")));

/** The official archive for one target. A target without a pin gets no app. */
export function nodeDistribution(pin, platform, arch) {
  const target = `${platform}-${arch}`;
  const pinned = pin.distributions[target];
  if (pinned === undefined) throw new Error(`${NODE_PIN} has no Node ${pin.nodeVersion} for ${target}`);
  const folder = `node-${pin.nodeVersion}-${target}`;
  const file = `${folder}.tar.gz`;
  return { ...pinned, folder, file, url: `https://nodejs.org/dist/${pin.nodeVersion}/${file}` };
}

const parts = (version) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(version).slice(1).map(Number);

function older(left, right) {
  const [a, b] = [parts(left), parts(right)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at !== -1 && a[at] < b[at];
}

/** Puts the pinned program, its license and its identity where the staged Core archive has its own. */
export function replacePrivateNode({ staging, metadata, pin, archivePath }) {
  const distribution = nodeDistribution(validateNodePin(pin), metadata.platform, metadata.arch);
  // Core's native modules in the archive are built for one module interface.
  if (String(metadata.nodeModuleAbi) !== pin.nodeModuleAbi) {
    throw new Error(`Core's modules need Node module version ${metadata.nodeModuleAbi}, the pinned Node has ${pin.nodeModuleAbi}`);
  }
  if (older(pin.nodeVersion, metadata.nodeVersion)) {
    throw new Error(`the Core archive already has Node ${metadata.nodeVersion}, newer than the pinned ${pin.nodeVersion}`);
  }
  const archive = readFileSync(archivePath);
  if (archive.length !== distribution.bytes || hash("sha256", archive) !== distribution.sha256) {
    throw new Error(`${distribution.file} is not the pinned official archive`);
  }
  const root = join(staging, NODE_FOLDER);
  const work = mkdtempSync(join(tmpdir(), "agenc-private-node-"));
  try {
    const members = ["bin/node", "LICENSE"];
    const result = spawnSync("/usr/bin/tar", ["-xzf", "-", "-C", work, ...members.map((name) => `${distribution.folder}/${name}`)], {
      input: archive, encoding: "utf8", env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    });
    if (result.status !== 0) throw new Error(`could not read ${distribution.file}: ${result.stderr || result.error}`);
    const facts = members.map((name, index) => {
      const source = join(work, distribution.folder, name);
      const destination = join(root, name);
      for (const path of [source, destination]) {
        if (!lstatSync(path).isFile()) throw new Error(`${name} of the private Node is not a regular file`);
      }
      copyFileSync(source, destination);
      chmodSync(destination, index === 0 ? 0o755 : 0o644);
      const bytes = readFileSync(destination);
      return { sha256: hash("sha256", bytes), bytes: bytes.length };
    });
    const identityPath = join(root, "identity.json");
    writeFileSync(identityPath, `${JSON.stringify({
      ...JSON.parse(readFileSync(identityPath, "utf8")),
      nodeVersion: pin.nodeVersion,
      nodeMajor: pin.nodeMajor,
      nodeModuleAbi: pin.nodeModuleAbi,
      nodeApiVersion: pin.nodeApiVersion,
      executable: "bin/node",
      executableSha256: facts[0].sha256,
      executableBytes: facts[0].bytes,
      license: "LICENSE",
      licenseSha256: facts[1].sha256,
      licenseBytes: facts[1].bytes,
    }, null, 2)}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { nodeVersion: pin.nodeVersion, archiveSha256: distribution.sha256, replacedVersion: metadata.nodeVersion };
}
