/** The first message on a computer where nobody set anything up, through the connector and the processes a Grok computer runs. */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { killProcesses, openChat, stopBots, type Chat } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { program } from "../testing/program.js";
import { eventually, startWorld, worldMissing, type BotHome, type World } from "../testing/world.js";
import { decideInChat } from "../words.js";

vi.setConfig({ testTimeout: 240_000 });
let world: World;
const homes = new Set<BotHome>();
/** The background part goes on by itself when a chat ends. */
const killRun = (home: BotHome): void => { try { process.kill((JSON.parse(readFileSync(home.paths.alive, "utf8")) as { pid: number }).pid, "SIGKILL"); } catch { /* it does not run */ } };
const newHome = (name: string): BotHome => { const home = world.newHome({ name }); homes.add(home); return home; };
afterEach(async () => { await stopBots(); for (const home of homes) killRun(home); homes.clear(); killProcesses(); await world?.close(); decideInChat(false); }, 60_000);

const FULL = "This computer has no space left, so AgenC cannot save what it does. When there is room again, ask for market_status before anything else.";
const CLOSED = "This computer does not let AgenC save its files in ~/.agenc-market. When it does again, ask for market_status before anything else.";
const addressOf = async (chat: Chat, call = "market_wallet"): Promise<string | undefined> => {
  const said = await chat.tool(call, call === "market_wallet" ? { action: "show" } : {}).catch(() => null);
  return said?.ok ? said.data?.address as string | undefined : undefined;
};
/** A connector for which each file ends after so many blocks of 512 bytes, as for all that it starts: a disk that is nearly full. */
async function littleRoom(blocks: number): Promise<string> {
  const command = join(world.dir, `connector-${blocks}`);
  writeFileSync(command, `#!/bin/sh\ntrap '' XFSZ\nulimit -f ${blocks}\nexec ${[process.execPath, ...world.clockArgs, await program("testing/start.ts")].map(part => `'${part}'`).join(" ")} "$@"\n`, { mode: 0o755 });
  return command;
}

describe.skipIf(worldMissing)("the first message", () => {
  it("makes one wallet for two chats at once, and its address stays the one that was told, also when everything is cut off on the way", async () => {
    world = await startWorld();
    for (const ms of [0, 300, 600, 900, 1_300, 60_000]) {
      const home = newHome(`cut-${ms}`), chats = await Promise.all([openChat(world, home), openChat(world, home)]);
      const told = Promise.all(chats.flatMap(chat => [addressOf(chat), addressOf(chat)]));
      await Promise.race([told, new Promise(resolve => setTimeout(resolve, ms))]);
      killRun(home);
      await world.killWallet(home.paths);
      for (const chat of chats) await chat.kill();
      const chat = await openChat(world, home), address = await eventually(() => addressOf(chat), `the wallet after ${ms} ms`, 60_000);
      expect(new Set([...(await told).filter(Boolean), home.config.bot]), `${ms} ms`).toEqual(new Set([address]));
      // Whoever heard it can send money there.
      await world.market.fundUsdc(address!, 3);
      expect(wordsOf(await chat.tool("market_wallet", { action: "show" }))).toContain("3.00 USDC");
      if (ms === 60_000) expect((await told).filter(Boolean)).toHaveLength(4);
    }
  });

  it("says that the disk is full or the folder is closed, and works when that is over", async () => {
    world = await startWorld();
    for (const blocks of [0, 1, 24]) {
      const home = newHome(`room-${blocks}`), chat = await openChat(world, home, await littleRoom(blocks));
      for (const call of ["market_wallet", "market_status"]) expect(await chat.tool(call, call === "market_wallet" ? { action: "show" } : {}), `${blocks} ${call}`).toMatchObject({ ok: false, error: "failed", again: "later", message: FULL });
      await chat.close();
      killRun(home);
      expect(await addressOf(await openChat(world, home)), `${blocks}`).toBe(home.config.bot);
    }
    const home = newHome("closed"), chat = await openChat(world, home);
    chmodSync(home.paths.home, 0o500);
    expect(await chat.tool("market_wallet", { action: "show" })).toMatchObject({ ok: false, again: "later", message: CLOSED });
    chmodSync(home.paths.home, 0o700);
    expect(await addressOf(chat)).toBe(home.config.bot);
  });

  it("changes nothing about a wallet whose person did not finish setting it up", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 0.1 }), { config, ownerKey, machineKey } = home.paths, key = readFileSync(machineKey, "utf8");
    homes.add(home);
    renameSync(config, config + ".later");
    const chat = await openChat(world, home);
    for (const call of ["market_wallet", "market_status"]) expect(await chat.tool(call, call === "market_wallet" ? { action: "show" } : {})).toMatchObject({ ok: false, error: "failed",
      message: expect.stringMatching(/^There is a wallet in this folder that nobody finished setting up\. Nothing was changed\. The person finishes it on the AgenC screen: /) });
    expect([existsSync(config), existsSync(ownerKey), readFileSync(machineKey, "utf8")]).toEqual([false, false, key]);
  });

  it.each([3_600, -3_600])("leads to money out, an order and a job where the clock of this computer is %s seconds behind", async seconds => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), service = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A poem.", priceLamports: 20_000_000n, replyPrefix: "Three lines." });
    await buyer.owner.call("agents.setBudget", { agentId: buyer.agentId, perDayCents: 10_000 });
    await world.market.advance(seconds);
    const { talk, yes } = await newBot(world, { sol: 0.3, usdc: 5 });
    const done = async (name: string, args: Record<string, unknown>) => expect(await yes((await talk(name, args)).data.ask)).toMatchObject({ ok: true, data: { state: "done" } });
    await done("market_wallet", { action: "send", to: buyer.main, amount: "1", asset: "USDC" });
    expect(await world.market.usdc(buyer.main)).toBe(1_000_000n);
    await done("market_buy", { action: "hire", service, request: "A haiku.", max_sol: "0.05" });
    const { task } = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    const { data: { job } } = await eventually(async () => { const said = await talk("market_work", { action: "take", task: task! }); return said.data?.state === "yours" && said; }, "the job", 60_000);
    expect(await talk("market_work", { action: "deliver", job, text: "The tern." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await done("market_wallet", { action: "limits", jobs: 2, days: 1 });
  });
});
