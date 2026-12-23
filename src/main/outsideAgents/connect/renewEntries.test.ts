/**
 * Connections an earlier AgenC Desktop made. Their entries start the Market bridge with the app's own binary; this build
 * starts it on the bundled Core's Node, and puts such an entry in the place of each one by itself.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BridgeCommand } from "../harnesses.js";
import { CONNECT_AGENT_IDS, CONNECT_AGENTS, type ConnectAgentId } from "./agentRegistry.js";
import { MarketConnections, RENEW_REASON, type MarketConnectionsDeps } from "./marketConnections.js";

const OLD = { command: "/opt/AgenC/agenc-desktop", args: ["/opt/AgenC/resources/outside-agents/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
const CORE = "/opt/AgenC/resources/agenc-core/node_modules/.agenc-node";
const NEW = { command: `${CORE}/bin/node`, args: OLD.args, env: { LD_LIBRARY_PATH: `${CORE}/lib` } };
const AGENTS = CONNECT_AGENT_IDS.filter(id => CONNECT_AGENTS[id].mcp.kind === "cli");

let home: string;
let data: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "renew-entries-"));
  data = join(home, "AgenC data");
  mkdirSync(join(data, "market-connect"), { recursive: true, mode: 0o700 });
  mkdirSync(join(data, "market-installations"), { mode: 0o700 });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const settingsOf = (agent: ConnectAgentId): string => {
  const { mcp } = CONNECT_AGENTS[agent];
  if (mcp.kind !== "cli") throw new Error("no settings");
  return mcp.settings({ HOME: home })[0]!;
};
const entryOf = (agent: ConnectAgentId): string => existsSync(settingsOf(agent)) ? readFileSync(settingsOf(agent), "utf8") : "";
const stored = () => JSON.parse(readFileSync(join(data, "market-connect", "agents.json"), "utf8")) as { agents: Record<string, Record<string, unknown>> };

/** What 0.1.38 left for this agent: its record, the pairing's file and the entry in the agent's own settings. */
function connectedBefore(agent: ConnectAgentId, options: { key?: boolean } = {}): string {
  const installation = `made_before_${agent}`;
  const file = join(data, "market-installations", installation + (options.key ? ".json" : ".pair.json"));
  writeFileSync(file, "{}", { mode: 0o600 });
  const book: ReturnType<typeof stored> = existsSync(join(data, "market-connect", "agents.json")) ? stored() : { agents: {} };
  book.agents[agent] = { installation, publicKey: "broker", ...(options.key ? {} : { brokerNetwork: "mainnet" }), connectedAt: 1_700_000_000_000, lastUsedAt: 1_700_000_100_000 };
  writeFileSync(join(data, "market-connect", "agents.json"), JSON.stringify(book), { mode: 0o600 });
  writeEntry(agent, OLD, file);
  return file;
}
function writeEntry(agent: ConnectAgentId, bridge: BridgeCommand, file: string): void {
  mkdirSync(dirname(settingsOf(agent)), { recursive: true });
  writeFileSync(settingsOf(agent), JSON.stringify({ mcp: { agenc_market: { command: [bridge.command, ...bridge.args, "--paired", file], environment: bridge.env } } }));
}

/** The app's next start. `cli` plays the agents' own commands: an add writes the settings, a remove empties them. */
function start(options: Partial<MarketConnectionsDeps> & { fails?: "add" | "remove"; missing?: boolean } = {}) {
  const { fails, missing, ...deps } = options;
  const ran: string[][] = [];
  const revoked: string[] = [];
  const connections = new MarketConnections({
    userDataPath: data, bridge: () => NEW, bridgeMark: "core-node", earlierEntriesStart: true, baseEnv: () => ({ HOME: home, PATH: "/bin" }),
    detect: async id => ({ id, installed: !missing, path: missing ? null : `/usr/bin/${id}`, version: "9.9.9" }),
    pair: async () => ({ network: "mainnet", id: "made_now", expiresAt: 1, config: { ...NEW, args: [...NEW.args, "--paired", join(data, "market-installations", "made_now.pair.json")] } }) as never,
    revokePaired: async id => { revoked.push(id); },
    marketOnlyBinding: () => { throw new Error("no bridge runs in this test"); },
    agentConnection: () => async () => { throw new Error("Market is not set up"); },
    run: async command => {
      const agent = command.file.split("/").pop() as ConnectAgentId;
      const what = command.args[1] as "add" | "remove";
      ran.push([agent, ...command.args]);
      if (what === fails) return { ok: false, output: "Error: it did not work" };
      mkdirSync(dirname(settingsOf(agent)), { recursive: true });
      writeFileSync(settingsOf(agent), what === "add" ? JSON.stringify(command.args) : "{}");
      return { ok: true, output: "Saved 'agenc_market'" };
    },
    ...deps,
  });
  return { connections, ran, revoked, view: async (agent: ConnectAgentId) => (await connections.state()).agents.find(entry => entry.id === agent) };
}

describe("an entry an earlier AgenC Desktop wrote", () => {
  it.each(AGENTS)("starts the bridge as this build does after the next start: %s", async agent => {
    const file = connectedBefore(agent);
    const { connections, ran, revoked } = start();
    await connections.renewEntries();
    expect(entryOf(agent)).toContain(NEW.command);
    expect(entryOf(agent)).toContain(file);
    expect(entryOf(agent)).not.toMatch(/ELECTRON_RUN_AS_NODE|agenc-desktop"/);
    // The agent's own commands did it, but for OpenCode, which has none to take an entry out.
    expect(ran.map(command => command[2])).toEqual(agent === "opencode" ? ["add"] : ["remove", "add"]);
    // The same connection: nothing was closed, and what is known about it stays.
    expect(revoked).toEqual([]);
    expect(stored().agents[agent]).toMatchObject({ installation: `made_before_${agent}`, bridge: "core-node", connectedAt: 1_700_000_000_000, lastUsedAt: 1_700_000_100_000 });
    // Once is enough.
    const later = start();
    await later.connections.renewEntries();
    expect(later.ran).toEqual([]);
    expect(await later.view(agent)).toMatchObject({ connected: true, reconnectReason: null });
  });

  it("keeps the key of a connection made without a pairing", async () => {
    const file = connectedBefore("codex", { key: true });
    const { connections, ran } = start();
    await connections.renewEntries();
    expect(ran[1]!.slice(-7)).toEqual([NEW.args[0], "--agent", "codex", "--desktop-data", data, "--credential", file]);
  });

  it("is left alone when the person took it out, and when another AgenC profile's stands there", async () => {
    connectedBefore("claude-code");
    connectedBefore("codex");
    writeFileSync(settingsOf("claude-code"), "{}");
    writeEntry("codex", OLD, "/home/ada/other profile/market-installations/another.pair.json");
    const before = entryOf("codex");
    const { connections, ran, view } = start();
    await connections.renewEntries();
    expect(ran).toEqual([]);
    expect(entryOf("codex")).toBe(before);
    expect(await view("codex")).toMatchObject({ connected: true, reconnectReason: null });
  });

  it("is not looked at where the bridge did not change", async () => {
    connectedBefore("codex");
    const { connections, ran } = start({ bridgeMark: null });
    await connections.renewEntries();
    expect(ran).toEqual([]);
    expect(stored().agents.codex!.bridge).toBeUndefined();
  });
});

describe("an AppImage's entry, which starts the copy its version made", () => {
  const copy = (name: string) => ({ command: `/home/ada/.config/AgenC/market-client-runtime/${name}/node`, args: [`/home/ada/.config/AgenC/market-client-runtime/${name}/market-bridge.mjs`], env: {} });
  const NOW = { ...copy("copy-of-0-1-40"), env: { LD_LIBRARY_PATH: "/home/ada/.config/AgenC/market-client-runtime/copy-of-0-1-40/lib" } };
  const version = (name: string, bridge = NOW) => start({ bridge: () => bridge, bridgeMark: `core-node, copied by ${name}` });

  it.each([undefined, "core-node", "core-node, copied by 0.1.39"])("is renewed by the next version (mark: %s)", async mark => {
    const file = connectedBefore("codex");
    writeEntry("codex", copy("copy-of-0-1-39"), file);
    if (mark !== undefined) {
      const book = stored();
      book.agents.codex!.bridge = mark;
      writeFileSync(join(data, "market-connect", "agents.json"), JSON.stringify(book));
    }
    const { connections, ran } = version("0.1.40");
    await connections.renewEntries();
    expect(ran.map(command => command[2])).toEqual(["remove", "add"]);
    expect(entryOf("codex")).toContain(NOW.command);
    expect(entryOf("codex")).toContain(`LD_LIBRARY_PATH=${NOW.env.LD_LIBRARY_PATH}`);
    expect(entryOf("codex")).toContain(file);
    expect(stored().agents.codex).toMatchObject({ bridge: "core-node, copied by 0.1.40", connectedAt: 1_700_000_000_000 });
    const again = version("0.1.40");
    await again.connections.renewEntries();
    expect(again.ran).toEqual([]);
  });

  it("is left as it is when the next version makes the same copy", async () => {
    const file = connectedBefore("codex");
    writeEntry("codex", NOW, file);
    const before = entryOf("codex");
    const { connections, ran } = version("0.1.41");
    await connections.renewEntries();
    expect(ran).toEqual([]);
    expect(entryOf("codex")).toBe(before);
    expect(stored().agents.codex).toMatchObject({ bridge: "core-node, copied by 0.1.41" });
  });
});

describe("an entry that cannot be renewed", () => {
  it("is said where it no longer starts, and stays connected where it does", async () => {
    connectedBefore("codex");
    for (const [earlierEntriesStart, connected, reconnectReason] of [[true, true, null], [false, false, RENEW_REASON]] as const) {
      const { connections, ran, view } = start({ missing: true, earlierEntriesStart });
      await connections.renewEntries();
      expect(ran).toEqual([]);
      expect(await view("codex")).toMatchObject({ connected, reconnectReason });
    }
    expect(RENEW_REASON).not.toMatch(/—|real|Node|ELECTRON/);
  });

  it("stays as it is when the agent does not let go of it", async () => {
    connectedBefore("codex");
    const { connections, ran, view } = start({ fails: "remove" });
    await connections.renewEntries();
    expect(ran.map(command => command[2])).toEqual(["remove"]);
    expect(entryOf("codex")).toContain(OLD.command);
    expect(await view("codex")).toMatchObject({ connected: true, reconnectReason: null });
    expect(stored().agents.codex!.bridge).toBeUndefined();
  });

  it("asks for Connect again once it is out and the new one is not in, and the next start puts it in", async () => {
    const file = connectedBefore("codex");
    const { connections, view } = start({ fails: "add" });
    await connections.renewEntries();
    expect(await view("codex")).toMatchObject({ connected: false, reconnectReason: RENEW_REASON });
    const next = start();
    await next.connections.renewEntries();
    expect(next.ran.map(command => command[2])).toEqual(["add"]);
    expect(entryOf("codex")).toContain(file);
    expect(await next.view("codex")).toMatchObject({ connected: true, reconnectReason: null });
  });

  it("is renewed by Connect with the same pairing", async () => {
    const file = connectedBefore("codex");
    let broken = true;
    const { connections, revoked, view } = start({ run: async command => {
      if (command.args[1] === "add" && broken) return { ok: false, output: "Error: busy" };
      writeFileSync(settingsOf("codex"), command.args[1] === "add" ? JSON.stringify(command.args) : "{}");
      return { ok: true, output: "" };
    } });
    await connections.renewEntries();
    expect((await view("codex"))!.connected).toBe(false);
    broken = false;
    const result = await connections.connect("codex");
    expect(result.ok && result.state.agents.find(entry => entry.id === "codex")).toMatchObject({ connected: true, reconnectReason: null });
    expect(entryOf("codex")).toContain(file);
    expect(revoked).toEqual([]);
  });

  it("is replaced by a new pairing on Connect when its own is gone, and the old one is closed", async () => {
    rmSync(connectedBefore("codex"));
    const { connections, ran, revoked, view } = start({ earlierEntriesStart: false });
    await connections.renewEntries();
    expect(await view("codex")).toMatchObject({ connected: false, reconnectReason: RENEW_REASON });
    expect((await connections.connect("codex")).ok).toBe(true);
    expect(revoked).toEqual(["made_before_codex"]);
    expect(ran.map(command => command[2])).toEqual(["remove", "add"]);
    expect(stored().agents.codex).toMatchObject({ installation: "made_now", bridge: "core-node" });
  });
});

it("settings that are put back are renewed too", async () => {
  connectedBefore("opencode", { key: true });
  const first = start({ bridgeMark: null });
  expect((await first.connections.disconnect("opencode")).ok).toBe(true);
  expect(entryOf("opencode")).not.toContain("made_before_opencode");
  const second = start();
  expect((await second.connections.undo("opencode")).ok).toBe(true);
  expect(entryOf("opencode")).toContain(NEW.command);
  expect(stored().agents.opencode).toMatchObject({ installation: "made_before_opencode", bridge: "core-node" });
});

it("names the clients paired by hand before, only where theirs may no longer start", async () => {
  connectedBefore("codex");
  for (const [id, invitation] of [["by_hand", {}], ["by_hand_now", { bridge: "core-node" }]] as const) {
    writeFileSync(join(data, "market-installations", `${id}.pair.json`), JSON.stringify(invitation));
  }
  expect((await start({ earlierEntriesStart: false }).connections.state()).earlierPairs).toEqual(["by_hand"]);
  expect((await start().connections.state()).earlierPairs).toBeUndefined();
  expect((await start({ bridgeMark: null }).connections.state()).earlierPairs).toBeUndefined();
});
