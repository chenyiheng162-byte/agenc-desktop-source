import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bridgeMark, bridgeRuntime } from "./bridgeRuntime.js";

const RESOURCES = "/opt/AgenC/resources";
const BRIDGE = `${RESOURCES}/outside-agents/market-bridge.mjs`;
const NODE = `${RESOURCES}/agenc-core/node_modules/.agenc-node/bin/node`;
const LIB = `${RESOURCES}/agenc-core/node_modules/.agenc-node/lib`;
const APP = "/opt/AgenC/agenc-desktop";
const build = (packaged: boolean, platform: NodeJS.Platform, core: Parameters<typeof bridgeRuntime>[0]["core"] = () => ({ nodeCommand: NODE })) =>
  bridgeRuntime({ packaged, platform, execPath: APP, bridgePath: BRIDGE, core });

describe("the Market bridge runs on a Node that ships with Desktop", () => {
  it("is the bundled Core's Node in an installed Mac or Linux build, with the library that ships beside it", () => {
    expect(build(true, "darwin")).toEqual({ command: NODE, args: [BRIDGE], env: {} });
    expect(build(true, "linux", () => ({ nodeCommand: NODE, nodeLibraryPath: LIB }))).toEqual({ command: NODE, args: [BRIDGE], env: { LD_LIBRARY_PATH: LIB } });
  });

  it("is missing rather than the app's binary when an installed build has no Core runtime", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(() => build(true, platform, () => null)).toThrow("Install the bundled Market runtime to reach Market from this agent.");
    }
  });

  it("is the app's binary as Node in development and on Windows", () => {
    for (const [packaged, platform] of [[false, "darwin"], [false, "linux"], [true, "win32"]] as const) {
      expect(build(packaged, platform)).toEqual({ command: APP, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: "1" } });
    }
  });

  it("marks what Connect and pairing make where it changed, and only there", () => {
    expect([bridgeMark({ packaged: true, platform: "darwin" }), bridgeMark({ packaged: true, platform: "linux" })]).toEqual(["core-node", "core-node"]);
    for (const [packaged, platform] of [[false, "darwin"], [false, "linux"], [true, "win32"]] as const) expect(bridgeMark({ packaged, platform })).toBeNull();
  });

  it("names the version in an AppImage, whose entries start the copy that version made", () => {
    const mark = (copiedBy: string | null) => bridgeMark({ packaged: true, platform: "linux", copiedBy });
    expect(mark("0.1.39")).not.toBe(mark("0.1.40"));
    expect(mark("0.1.39")).not.toBe("core-node");
    expect(mark(null)).toBe("core-node");
    const boot = readFileSync(join(__dirname, "outsideAgentsBoot.ts"), "utf8");
    expect(boot).toContain("copiedBy: inAppImage() ? app.getVersion() : null");
    expect(boot).toContain("core.nodeCommand,marketBridgePath(),core.nodeLibraryPath)");
  });

  it("is the one choice behind terminal tabs, chats, Connect and pairing", () => {
    const boot = readFileSync(join(__dirname, "outsideAgentsBoot.ts"), "utf8");
    expect(boot).toContain("bridge: appBridge,");
    expect(boot).toContain("bridge: externalMarketBridge,");
    expect(boot).not.toMatch(/ELECTRON_RUN_AS_NODE/);
  });
});
