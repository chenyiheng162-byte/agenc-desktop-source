#!/usr/bin/env node
// Windows x64 only. Run with the unpacked app's resources directory, or
// without arguments to check the helper shipped in this repository.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

assert.equal(process.platform, "win32", "This check requires native Windows.");
assert.equal(process.arch, "x64");
const source = fileURLToPath(new URL("../packaging/windows-sandbox/", import.meta.url));
const pin = JSON.parse(readFileSync(join(source, "launcher.json"), "utf8"));
const resources = process.argv[2];
if (resources) assert.ok(isAbsolute(resources));
const helper = resources ? join(resources, "agenc-core", pin.helper) : join(source, "agenc-windows-sandbox.exe");
assert.ok(lstatSync(helper).isFile());
assert.equal(createHash("sha256").update(readFileSync(helper)).digest("hex"), pin.sha256);
if (resources) {
  const manifest = JSON.parse(readFileSync(join(resources, "agenc-core", "runtime-manifest.json"), "utf8"));
  assert.equal(manifest.platform, "win");
  assert.equal(manifest.arch, "x64");
  assert.equal(manifest.bins.node, pin.node);
  assert.equal(manifest.integrity.find(entry => entry.path === pin.helper)?.sha256, pin.sha256);
}
function check(args, expected) {
  const child = spawnSync(helper, args, {
    cwd: dirname(helper), windowsHide: true, shell: false, timeout: 20000,
    env: { AGENC_SANDBOX_TEST_MARKER: "test-only" },
    maxBuffer: 4096, encoding: "utf8",
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, "Windows isolation or shell test failed");
  assert.equal(child.stdout.trim(), expected);
}
check(["--probe"], "agenc-appcontainer-v1");
const bash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
assert.ok(lstatSync(bash).isFile(), "Install Git for Windows in its standard location.");
// Only create a scratch file inside this profile. A second profile starts empty.
const clean = 'test -z "$AGENC_SANDBOX_TEST_MARKER" && test ! -e .agenc-check';
check(["--", bash, "--noprofile", "--norc", "-c",
  clean + ' && printf ok > .agenc-check && test -s .agenc-check && printf "%s" "$1"', "shell", "arg with spaces"], "arg with spaces");
check(["--", bash, "--noprofile", "--norc", "-c", clean + " && printf clean"], "clean");
console.log("PASS  Windows AppContainer token, job membership, Git Bash, arguments and fresh scratch folders.");
