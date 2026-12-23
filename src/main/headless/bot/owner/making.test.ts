import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { openService } from "../background/wallet.js";
import { botPaths } from "../paths.js";
import { readOwnerKey } from "../store/key.js";
import { Home } from "./home.js";
import { BOT_SCOPE, botAmong, makeWallet, openAgain, type Making } from "./making.js";
import { Ui } from "./pages.js";
import { chooseBot } from "./setup.js";
import { buildPrograms, Seat, walletService } from "./testing/person.js";

const agent = (id: string, name: string, scope: string | null = null) => ({ id, name, scope, address: `${id.repeat(6)}US517G5965aydkZ46HS38QLi7UQiSoju${id.repeat(6)}` }) as AgentView;

describe("which wallet of a backup is the bot's", () => {
  it.each([
    ["the one with the bot's own scope, whatever else is there", [agent("a", "Bot"), agent("b", "Agent 2", BOT_SCOPE)], "b"],
    ["the one called Bot when an older version dropped the scope", [agent("a", "Agent 1"), agent("b", "Bot")], "b"],
    ["the only one without a scope, whatever its name", [agent("a", "Lena's helper"), agent("b", "Codex", "codex")], "a"],
    ["none of those that belong to another program: the bot gets one of its own", [agent("b", "Codex", "codex")], "new"],
    ["a new one when there is none", [], "new"],
  ] as const)("is %s", async (_name, agents, expected) => {
    const ask = vi.fn();
    const found = await botAmong(agents, ask);
    expect(found === "new" ? found : found.id).toBe(expected);
    expect(ask).not.toHaveBeenCalled();
  });
  it("is the owner's choice when there are several", async () => {
    const agents = [agent("a", "Agent 1"), agent("b", "Agent 2"), agent("c", "Codex", "codex")];
    const ask = vi.fn(async (free: readonly AgentView[]) => free[1]!);
    expect(await botAmong(agents, ask)).toBe(agents[1]);
    expect(ask.mock.calls[0]![0].map(({ id }) => id)).toEqual(["a", "b"]);
  });
  it.each([[84, 24], [60, 18], [46, 30]])("stands on one page with the start and the end of each address, in %i x %i", async (columns, rows) => {
    const agents = ["a", "b", "c", "d", "e"].map((id, index) => agent(id, `Agent ${index + 1}`));
    const seat = new Seat(columns, rows);
    const ui = new Ui(seat.port, () => ({ wallet: "none yet", risk: null, canStop: false }));
    try {
      const chosen = chooseBot(ui, agents);
      await seat.see("Which of these is your bot's wallet?");
      expect(seat.prose).toContain("2 Agent 2, bbbbbb...bbbbbb");
      expect(seat.prose).toContain("N None of these: make a new one");
      expect(seat.prose).not.toContain("too small");
      await seat.choose("2");
      expect(await chosen).toBe(agents[1]);
      const none = chooseBot(ui, agents);
      await seat.choose("n");
      expect(await none).toBe("new");
    } finally {
      ui.close();
    }
  });
});

describe.skipIf(walletService === null)("a passphrase that AgenC makes and keeps itself", () => {
  let base: string, service: string;
  beforeAll(() => { base = mkdtempSync(join(tmpdir(), "making-")); ({ service } = buildPrograms(base)); }, 60_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("arrives with its wallet, opens it, and leaves with it when another one takes its place", async () => {
    const home = new Home(botPaths(join(base, "home", ".agenc-market")));
    home.prepare();
    const said: string[] = [];
    const making: Making = { home, network: "mainnet", version: "1", program: [process.execPath, service], now: Date.now, say: line => said.push(line), log: line => said.push(line), whichBot: async () => "new",
      open: openService({ argv: [process.execPath, service], line: { rpcUrl: "http://127.0.0.1:9" } }) };
    expect(await makeWallet(making, "kept", null)).toEqual({ aside: null });
    const file = home.paths.ownerKey, first = readOwnerKey(home.paths.ownerKey)!, { owner } = home.config()!;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await openAgain(making, Buffer.from(first))).toMatchObject({ owner });
    await expect(openAgain(making, Buffer.from("a passphrase of somebody"))).rejects.toMatchObject({ code: "NOT_ALLOWED" });

    const { aside } = await makeWallet(making, "kept", null);
    const second = readOwnerKey(home.paths.ownerKey)!;
    expect(second).not.toBe(first);
    expect(await openAgain(making, Buffer.from(second))).not.toMatchObject({ owner });
    expect(readFileSync(join(aside!, "secret", "owner.key"), "utf8").trim()).toBe(first);
    // It is said nowhere and stands in no other file.
    expect(said.join("\n")).not.toContain(second);
    for (const entry of readdirSync(home.paths.home, { recursive: true, withFileTypes: true }))
      if (entry.isFile() && entry.name !== "owner.key") expect(readFileSync(join(entry.parentPath, entry.name), "latin1"), entry.name).not.toContain(second);
    expect(readdirSync(home.paths.home).filter(name => name.startsWith("new-"))).toEqual([]);
    expect(existsSync(join(aside!, "wallet"))).toBe(true);
  }, 120_000);
});
