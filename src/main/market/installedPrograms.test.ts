/** The programs Market runs on: an installed app takes its own, a development copy the ones named for it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobRoomProgram, marketNode, resolveMarketService } from "./marketBoot.js";

const { source } = vi.hoisted(() => ({ source: 'process.stdout.write("wallet")' }));
vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));
vi.mock("../../../packaging/wallet-service.json", async () => {
  const { createHash } = await import("node:crypto");
  return { default: { bundle: { bytes: Buffer.byteLength(source), sha256: createHash("sha256").update(source).digest("hex") } } };
});

const BUNDLED = "/opt/AgenC/resources/agenc-core/node_modules/.agenc-node/bin/node";
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "installed-programs-"));
  for (const folder of ["resources/agenc-wallet", "elsewhere"]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, "service.mjs"), source);
    writeFileSync(join(root, folder, "job-room.mjs"), "");
  }
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("an installed app", () => {
  const named = () => ({
    AGENC_WALLET_NODE: join(root, "elsewhere", "node"),
    AGENC_WALLET_SERVICE: join(root, "elsewhere", "service.mjs"),
    AGENC_JOB_ROOM_PROGRAM: join(root, "elsewhere", "job-room.mjs"),
  });

  it("runs the wallet on the bundled Node and on nothing else", () => {
    const onPath = vi.fn(() => "/usr/bin/node");
    expect(marketNode({ env: named(), isPackaged: true, bundled: () => BUNDLED, onPath })).toBe(BUNDLED);
    expect(() => marketNode({ env: named(), isPackaged: true, bundled: () => undefined, onPath })).toThrow("no bundled Node runtime");
    expect(onPath).not.toHaveBeenCalled();
  });

  it("runs the wallet program and the job room in its own resources", () => {
    const where = { env: named(), isPackaged: true, resourcesPath: join(root, "resources"), appPath: root };
    expect(resolveMarketService(where)?.file).toBe(join(root, "resources", "agenc-wallet", "service.mjs"));
    expect(jobRoomProgram({ ...where, userDataPath: root, platform: "linux" })).toBe(join(root, "resources", "agenc-wallet", "job-room.mjs"));
    // One that is not there is missing, although the environment names a file with the very same bytes.
    rmSync(join(root, "resources", "agenc-wallet"), { recursive: true });
    expect(resolveMarketService(where)).toBeNull();
    expect(jobRoomProgram({ ...where, userDataPath: root, platform: "linux" })).toBeNull();
  });
});

it("a development copy takes the programs named for it, else the ones it finds", () => {
  const onPath = () => "/usr/bin/node";
  const bundled = () => { throw new Error("a development copy has none"); };
  expect(marketNode({ env: { AGENC_WALLET_NODE: " /home/ada/node " }, isPackaged: false, bundled, onPath })).toBe("/home/ada/node");
  expect(marketNode({ env: {}, isPackaged: false, bundled, onPath })).toBe("/usr/bin/node");
  expect(() => marketNode({ env: {}, isPackaged: false, bundled, onPath: () => null })).toThrow("no Node runtime on PATH");
  const file = join(root, "elsewhere", "service.mjs");
  const where = { env: { AGENC_WALLET_SERVICE: file, AGENC_JOB_ROOM_PROGRAM: join(root, "elsewhere", "job-room.mjs") },
    isPackaged: false, resourcesPath: join(root, "resources"), appPath: root };
  expect(resolveMarketService(where)).toEqual({ file, kind: "bundle" });
  expect(jobRoomProgram({ ...where, userDataPath: root, platform: "linux" })).toBe(where.env.AGENC_JOB_ROOM_PROGRAM);
});
