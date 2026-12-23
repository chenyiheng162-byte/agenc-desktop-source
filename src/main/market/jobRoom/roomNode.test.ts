/**
 * The room runs two small scripts of its own on this computer: a program its self-test must not see from inside, and on a Mac
 * the one that stops the virtual machine with the program that started it. They run on the Node the host names.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { roomSelfTest } from "./probe.js";
import * as machine from "./room.js";
import { VFKIT_SUPERVISOR } from "./vz.js";

let dir: string, node: machine.RoomNode, ran: () => string[][];
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "agenc-room-node-")));
  const calls = join(dir, "calls");
  // Core's Node: notes how it was started, then is that Node.
  writeFileSync(join(dir, "node"), `#!/bin/sh
{ printf '%s\\0' "\${ROOM_NODE_LIBRARIES:-none}" "$@"; printf '\\1'; } >> "${calls}"
exec "${process.execPath}" "$@"
`, { mode: 0o755 });
  node = { command: join(dir, "node"), env: { PATH: process.env.PATH, ROOM_NODE_LIBRARIES: "/core/lib" } };
  ran = () => existsSync(calls) ? readFileSync(calls, "utf8").split("\u0001").slice(0, -1).map(call => call.split("\0").slice(0, -1)) : [];
});
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("the Node a room's own scripts run on", () => {
  it("is the one the host names, with its environment, for the program the self-test looks for", async () => {
    vi.spyOn(machine, "openRoom").mockImplementation(async (_host, _assets, room) => {
      // The program is running by the time the room looks for it.
      await vi.waitFor(() => expect(ran()).toHaveLength(1), { timeout: 5_000, interval: 10 });
      return { dir: room } as machine.Room;
    });
    vi.spyOn(machine, "closeRoom").mockResolvedValue(undefined);
    vi.spyOn(machine, "runInRoom").mockResolvedValue({ ...machine.notRun("the stand-in room ran nothing") });
    const report = await roomSelfTest({ kind: "kvm", qemu: "/usr/bin/qemu", bwrap: "/usr/bin/bwrap", node }, {} as never, dir);
    expect(report.failure).toBe("the stand-in room ran nothing");
    expect(ran()).toEqual([["/core/lib", "-e", "setTimeout(() => {}, 120000)", expect.stringMatching(/^[0-9a-f]{32}$/)]]);
  });

  it("must start: a self-test without that program does not pass", async () => {
    vi.spyOn(machine, "openRoom").mockImplementation(async (_host, _assets, room) => { await new Promise(done => setTimeout(done, 100)); return { dir: room } as machine.Room; });
    vi.spyOn(machine, "closeRoom").mockResolvedValue(undefined);
    vi.spyOn(machine, "runInRoom").mockResolvedValue({ ...machine.notRun(""), failure: null, exitCode: 0, output: "" });
    const report = await roomSelfTest({ kind: "kvm", qemu: "/q", bwrap: "/b", node: { command: join(dir, "missing"), env: {} } }, {} as never, dir);
    expect(report.ok).toBe(false);
    expect(report.failure).toMatch(/ENOENT/);
  });

  it("is the one the host names for a Mac room's virtual machine", async () => {
    for (const name of ["kernel.bin", "system.img", "vfkit", "work.img", "initrd.img"]) writeFileSync(join(dir, name), "stand-in");
    const pin = { version: 3, arch: "aarch64" as const, kernel: { file: "kernel.bin", bytes: 8, sha256: "0".repeat(64) }, rootfs: { file: "system.img", bytes: 8, sha256: "0".repeat(64) } };
    await machine.runInRoom({
      host: { kind: "vz", vfkit: join(dir, "vfkit"), sandboxExec: join(dir, "no-sandbox-exec"), arch: "aarch64", node },
      assets: { dir, kernel: "kernel.bin", rootfs: "system.img", version: 3, pin }, dir, limits: machine.ROOM_LIMITS, formatted: false,
      own: { kernel: join(dir, "kernel.bin"), rootfs: join(dir, "system.img"), vfkit: join(dir, "vfkit"), identities: [] },
    }, "true", 5);
    expect(ran()).toHaveLength(1);
    expect(ran()[0]!.slice(1, 5)).toEqual(["-e", VFKIT_SUPERVISOR, "/bin/sh", "-c"]);
  });

  it("is named by Desktop for every room it opens itself", () => {
    const controls = readFileSync(join(__dirname, "..", "peerControls.ts"), "utf8");
    expect(controls).toContain("node: roomNode(),");
    expect(controls).toContain("readyRoomHost(local)");
    expect(controls).toContain("node: local.node,");
    expect(controls).toContain("rehearseService(await this.#local(agent), draft, sample)");
  });
});
