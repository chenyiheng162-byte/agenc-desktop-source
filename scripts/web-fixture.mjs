import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const here = fileURLToPath(new URL(".", import.meta.url));
export const web = resolve(here, "../out/agenc-web");
export async function fixture(node = process.execPath, apiKey = "test-key-not-for-the-page") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "web-profile-"));
  const core = join(root, "agenc-core");
  const folder = join(root, "my project");
  const runtime = "node_modules/@tetsuo-ai/runtime";
  const cli = runtime + "/bin/agenc.cjs";
  const integrity = [];
  function file(path, data) {
    const target = join(core, path);
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, data, { mode: 0o700 });
    integrity.push({ path, sha256: createHash("sha256").update(data).digest("hex"), bytes: Buffer.byteLength(data) });
  }
  mkdirSync(folder);
  writeFileSync(join(folder, "notes.txt"), "A project file");
  cpSync(web, join(root, "agenc-web"), { recursive: true });
  file(cli, readFileSync(join(here, "web-test-core.cjs")));
  file(runtime + "/bin/agenc-linux-sandbox", "#!/bin/sh\nexit 1\n");
  file(runtime + "/package.json", "{}");
  file(runtime + "/dist/agenc-process-broker", "#!/bin/sh\n[ ! -f test.broken-broker ] || exit 127\necho 'AGB2 owner-pid seccomp-snapshot-sealed-v1'\n");
  file(runtime + "/dist/agenc-landlock-run", "#!/bin/sh\necho 'landlock: fully enforced'\n");
  for (const name of ["dist/VERSION", "dist/bin/agenc.js", "dist/bin/agenc-main.js"]) file(runtime + "/" + name, "{}");
  file("node_modules/.agenc-node/identity.json", "{}");
  file("node", '#!/bin/sh\nexec "$TEST_NODE" "$@"\n');
  writeFileSync(join(core, "runtime-manifest.json"), JSON.stringify({
    schemaVersion: 1, platform: process.platform, arch: process.arch, runtimeVersion: "0.19.38",
    sha256: "0".repeat(64), bins: { node: "node", agenc: cli }, integrity,
  }));
  const provider = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    res.end("Answer for " + text);
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const children = new Set();
  const homes = { HOME: root, XDG_STATE_HOME: root };
  function start(args = [], profile, noKey = false, input = "pipe", path = process.env.PATH) {
    const environment = {
      PATH: path, TMPDIR: root, ...homes,
      TEST_NODE: node, OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port,
      ...(!noKey && { OPENAI_API_KEY: apiKey }),
    };
    const cmd = [node, "--import", join(here, "web-offline.mjs"), join(root, "agenc-web/host.mjs"), "--folder", folder, ...args];
    if (profile) cmd.unshift(process.env.CLOUD_VM, ...profile.split(" "), "/usr/bin/env",
      ...Object.entries(environment).map(pair => pair.join("=")));
    const child = spawn(cmd[0], cmd.slice(1), { cwd: root, stdio: [input, "pipe", "pipe"], env: environment });
    children.add(child);
    let errors = "";
    child.stderr.on("data", data => { errors += data; });
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ended = once(child, "close").then(([code]) => { children.delete(child); return code; });
    async function line() {
      const row = await output.next();
      if (row.done) throw new Error("Host ended before the next line. " + errors.slice(0, 180));
      return row.value;
    }
    return { child, ended, line, errors: () => errors };
  }
  return { start, root, folder, homes, async close() {
    for (const child of children) {
      if (child.stdin) child.stdin.end();
      else child.kill();
    }
    await Promise.all([...children].map(child => once(child, "close")));
    provider.closeAllConnections();
    provider.close();
    rmSync(root, { force: true, recursive: true });
  } };
}
