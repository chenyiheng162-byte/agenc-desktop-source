import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../packaging/windows-sandbox/", import.meta.url));
const pin = JSON.parse(readFileSync(join(source, "launcher.json"), "utf8"));

// Require the built overlay to contain the same helper contract. A stale
// Core pin must stop a Windows build even if the executable itself is valid.
function containsWindowsBackend(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && containsWindowsBackend(path)) return true;
    if (entry.isFile() && /\.(?:m?js|cjs)$/.test(entry.name)) {
      const code = readFileSync(path, "utf8");
      if (code.includes(pin.sha256) && code.includes("agenc-appcontainer-v1")) return true;
    }
  }
  return false;
}

export function stageWindowsSandbox(staging, metadata) {
  if (metadata.platform !== "win") return [];
  if (metadata.arch !== "x64" || metadata.bins.node !== pin.node ||
      !containsWindowsBackend(join(staging, "node_modules/@tetsuo-ai/runtime/dist"))) {
    throw new Error("Windows Desktop requires the x64 Core AppContainer overlay and matching helper.");
  }
  const file = join(source, "agenc-windows-sandbox.exe");
  if (!lstatSync(file).isFile()) throw new Error("Missing Windows sandbox helper.");
  const image = readFileSync(file);
  if (createHash("sha256").update(image).digest("hex") !== pin.sha256) {
    throw new Error("Windows sandbox helper failed its integrity check.");
  }
  // The private Node and containing directories have already been checked.
  writeFileSync(join(staging, pin.helper), image, { mode: 0o755, flag: "wx" });
  return [pin.helper];
}
