import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import type { BridgeCommand } from "../harnesses.js";
import { appImageBridge } from "./appImageBridge.js";

it("keeps one verified client runtime across AppImage mounts and refuses changed installed bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "appimage-client-"));
  const data = join(root, "owner");
  const provision = (mount: string) => {
    mkdirSync(mount);
    for (const file of [
      "node",
      "market-bridge.mjs",
      "paired-client.mjs",
      "purchase-intent.mjs",
      "market-tools.json",
    ])
      writeFileSync(join(mount, file), file);
    return appImageBridge(
      data,
      join(mount, "node"),
      join(mount, "market-bridge.mjs"),
    );
  };
  try {
    const first = provision(join(root, "mount-1"));
    rmSync(join(root, "mount-1"), { recursive: true });
    expect(readFileSync(first.command, "utf8")).toBe("node");
    expect(provision(join(root, "mount-2"))).toEqual(first);
    writeFileSync(first.args[0]!, "changed");
    expect(() => provision(join(root, "mount-3"))).toThrow("changed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("takes the libraries Core ships beside its Node along, and tells the client where they are", () => {
  const root = mkdtempSync(join(tmpdir(), "appimage-client-"));
  const mount = join(root, "mount");
  mkdirSync(join(mount, "lib"), { recursive: true });
  for (const file of ["node", "market-bridge.mjs", "paired-client.mjs", "purchase-intent.mjs", "market-tools.json"]) writeFileSync(join(mount, file), file);
  writeFileSync(join(mount, "lib", "libatomic.so.1"), "library");
  const provision = (libraries?: string) => appImageBridge(join(root, "owner"), join(mount, "node"), join(mount, "market-bridge.mjs"), libraries);
  try {
    const bare = provision();
    expect(bare.env).toEqual({});
    const entry = provision(join(mount, "lib"));
    const folder = join(entry.command, "..", "lib");
    expect(entry.env).toEqual({ LD_LIBRARY_PATH: folder });
    expect(readdirSync(folder)).toEqual(["libatomic.so.1"]);
    // A copy without them is another copy: it stays for a client set up with it.
    expect(entry.command).not.toBe(bare.command);
    expect(readFileSync(bare.command, "utf8")).toBe("node");
    expect(provision(join(mount, "lib"))).toEqual(entry);
    writeFileSync(join(folder, "libatomic.so.1"), "changed");
    expect(() => provision(join(mount, "lib"))).toThrow("changed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The library this Node itself needs and Core ships beside its own: libatomic, where the system has it. */
const library = process.platform === "linux" ? /\/\S*\/libatomic\.so\.1\S*$/m.exec(readFileSync("/proc/self/maps", "utf8"))?.[0] : undefined;

it.skipIf(library === undefined)("starts after the AppImage has ended on a computer that does not have that library", async () => {
  const root = mkdtempSync(join(tmpdir(), "appimage-client-"));
  const mount = join(root, "mount");
  mkdirSync(join(mount, "lib"), { recursive: true });
  // No system has a library of this name, so this Node finds it only where the package brings it.
  const node = readFileSync(process.execPath);
  for (let at = node.indexOf("libatomic.so.1\0"); at !== -1; at = node.indexOf("libatomic.so.1\0", at + 1)) node.write("libabsent.so.1", at);
  writeFileSync(join(mount, "node"), node);
  chmodSync(join(mount, "node"), 0o755);
  copyFileSync(library!, join(mount, "lib", "libabsent.so.1"));
  for (const file of ["market-bridge.mjs", "paired-client.mjs", "purchase-intent.mjs"]) copyFileSync(resolve("src/main/outsideAgents", file), join(mount, file));
  writeFileSync(join(mount, "market-tools.json"), JSON.stringify({ instructions: "", tools: [{ name: "market_find", inputSchema: { type: "object" } }] }));
  const start = (entry: BridgeCommand) => spawn(entry.command, [...entry.args, "--agent", "codex", "--desktop-data", join(root, "owner")],
    { env: { HOME: root, PATH: "/usr/bin:/bin", ...entry.env }, cwd: root });
  try {
    const entry = appImageBridge(join(root, "owner"), join(mount, "node"), join(mount, "market-bridge.mjs"), join(mount, "lib"));
    rmSync(mount, { recursive: true });
    // Without the path of the entry this is that computer.
    const without = start({ ...entry, env: {} });
    let said = "";
    without.stderr.on("data", chunk => { said += String(chunk); });
    expect((await once(without, "close"))[0]).toBe(127);
    expect(said).toMatch(/libabsent\.so\.1: cannot open shared object file/);
    const bridge = start(entry);
    let out = "";
    bridge.stdout.on("data", chunk => { out += String(chunk); });
    bridge.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    expect((await once(bridge, "close"))[0]).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ id: 1, result: { tools: [{ name: "market_find" }] } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
