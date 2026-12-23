import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stageWindowsSandbox } from "./stage-windows-sandbox.mjs";
const pin = JSON.parse(readFileSync(new URL("../packaging/windows-sandbox/launcher.json", import.meta.url), "utf8"));
const win = { platform: "win", arch: "x64", bins: { node: pin.node } };

test("staging is Windows x64 only and needs a matching Core backend", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agenc-win-stage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, "node_modules/@tetsuo-ai/runtime/dist/bin");
  mkdirSync(dist, { recursive: true });
  mkdirSync(join(root, "node_modules/.agenc-node"), { recursive: true });
  for (const platform of ["darwin", "linux"]) {
    assert.deepEqual(stageWindowsSandbox(root, { ...win, platform }), []);
  }
  assert.throws(() => stageWindowsSandbox(root, win), /overlay/);
  writeFileSync(join(dist, "core.js"), JSON.stringify(["agenc-appcontainer-v1", pin.sha256]));
  assert.throws(() => stageWindowsSandbox(root, { ...win, arch: "arm64" }), /x64/);
  assert.throws(() => stageWindowsSandbox(root, { ...win, bins: { node: "bin/node.exe" } }), /x64/);
  assert.deepEqual(stageWindowsSandbox(root, win), [pin.helper]);
  const image = readFileSync(join(root, pin.helper));
  assert.equal(createHash("sha256").update(image).digest("hex"), pin.sha256);
  assert.equal(image.toString("ascii", 0, 2), "MZ");
  assert.equal(image.readUInt16LE(image.readUInt32LE(0x3c) + 4), 0x8664);
  assert.throws(() => stageWindowsSandbox(root, win), /EEXIST/);
});
