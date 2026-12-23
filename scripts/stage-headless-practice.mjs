// Rebuild the lab from a pinned Linux fixture. None of these assets are part of
// the production build. There are no downloads, dependency scripts or installers.
import { buildSync } from "esbuild";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
if (process.argv.length !== 4) {
  throw new Error("Pass the extracted practice fixture directory and a new output directory.");
}
const input = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const pins = {
  "legal/EULA.txt": "c5d682e12eb4a9fdab6a4c5d7467528612f939cd8ffec6c5609eddffe3946af0",
  "legal/LICENSE.txt": "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0",
  "legal/NOTICE.txt": "f5a05bb5d204ea9cda8bb669de7efc1634ccb842e09b730eae3da847d18472de",
  "legal/THIRD-PARTY-LICENSES.txt": "46b783ca444d6669c88b47578a77f038ab417dee6632258c14b5d799db807e92",
  "legal/agenc-wallet-LICENSE.txt": "5138e1339013bf2412f6a3c0097914c3e4a76a8818201ab52f77a2ac67e7c451",
  "legal/litesvm-upstream-license.txt": "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4",
  "legal/sdk-license.txt": "5138e1339013bf2412f6a3c0097914c3e4a76a8818201ab52f77a2ac67e7c451",
  "legal/solana-kit-license.txt": "c181f3e6911f515d2b5d18513f8e24fba252c36856978fa80b01249fa813453f",
  "node_modules/litesvm/index.js": "3d12b2752ac869961602170f19c91ab1ce01a4fe45a89b13940d225a62957d2f",
  "node_modules/litesvm/litesvm.linux-x64-gnu.node": "0dd6a65559a3d02b45da9631d3014a8dd8fc2ea5b27d827b6425763a8b40b4bb",
  "node_modules/litesvm/package.json": "e11b6f32c8a6e285296396f7a79a15975d6dc5a22128817ea917a77806d6b0c9",
  "testing-assets/agenc_coordination.so": "fa56b36b9175f7c1424c8119385e88ee116320d9ab08dc3f590ef662580b5e35"
};
const wallet = JSON.parse(readFileSync(join(root, "packaging/wallet-service.json"), "utf8"));
pins["agenc-wallet/service.mjs"] = wallet.bundle.sha256;
const files = new Map();
for (const [name, expected] of Object.entries(pins)) {
  const file = join(input, name);
  if (!lstatSync(file).isFile()) throw new Error("Missing fixture " + name);
  const bytes = readFileSync(file);
  if (digest(bytes) !== expected) throw new Error("Unexpected fixture digest for " + name);
  files.set(name, bytes);
}
files.set("lib/market.mjs", readFileSync(join(root, "out/agenc-web/market.mjs")));
files.set("headless-worker-lab.py", readFileSync(join(root, "scripts/headless-worker-lab.py")));
files.set("README.md", readFileSync(join(root, "docs/headless-practice.md")));
const built = buildSync({
  absWorkingDir: root, entryPoints: ["scripts/headless-practice.ts"], bundle: true,
  platform: "node", target: "node24", format: "esm", write: false,
});
files.set("practice.mjs", built.outputFiles[0].contents);
process.umask(0o077);
mkdirSync(output, { mode: 0o700 });
let manifest = "";
for (const name of [...files.keys()].sort()) {
  const file = join(output, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, files.get(name), { flag: "wx" });
  manifest += digest(files.get(name)) + "  ./" + name + "\n";
}
writeFileSync(join(output, "SHA256SUMS"), manifest, { flag: "wx" });
console.log("Staged", files.size, "practice files.");
