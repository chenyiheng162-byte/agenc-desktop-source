/**
 * The market command without a window (`market.mjs --agent-channel`) in front of the wallet service, on the practice
 * marketplace. One run of it is one chat: it hires alone at the price it was shown, and at no other one.
 */
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { build } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventually, startWorld, worldMissing, type Party, type World } from "./bot/testing/world.js";

/** The connections the world opened, for the grant the command's launcher hands it. */
const opened = vi.hoisted(() => [] as Array<{ socketPath: string; token: string; actAs?: string }>);
vi.mock("../../vendor/agenc-wallet/socket-client.js", async original => {
  const real = await original<typeof import("../../vendor/agenc-wallet/socket-client.js")>();
  return { ...real, connectWallet: (options: Parameters<typeof real.connectWallet>[0]) => { opened.push(options); return real.connectWallet(options); } };
});

let world: World | undefined;
const closers: Array<() => unknown> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); await world?.close(); world = undefined; opened.length = 0; }, 40_000);

/** One run of the command for this buyer's agent. `folder` holds the program and the purchase journal, which outlives a run. */
async function run(folder: string, buyer: Party, installation: string) {
  const { socketPath, token } = opened.find(row => row.actAs === buyer.agentId)!;
  const child = spawn(process.execPath, [join(folder, "market.mjs"), "--agent-channel"], { env: { HOME: folder, PATH: process.env.PATH }, stdio: ["pipe", "pipe", "inherit", "pipe"] });
  closers.push(() => child.kill());
  const [input, output, , grant] = child.stdio as unknown as [Writable, Readable, null, Writable];
  grant.write(JSON.stringify({ agentId: buyer.agentId, agentToken: createHmac("sha256", token).update(`agent:${buyer.agentId}`).digest("hex"), socketPath,
    network: "sandbox", access: "trade", capabilities: [], installation: { id: installation, journal: folder }, expiresAt: Date.now() + 300_000 }) + "\n");
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  let last = 0;
  const send = (packet: object) => input.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
  const ask = async (method: string, params: object) => {
    const id = ++last;
    for (send({ method, id, params });;) {
      const { value, done } = await lines.next();
      if (done) throw new Error("The command stopped.");
      const answer = JSON.parse(value);
      if (answer.id === id) return answer.result;
    }
  };
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } });
  send({ method: "notifications/initialized" });
  return async (name: string, args: object) => JSON.parse((await ask("tools/call", { name, arguments: args })).content[0].text) as Record<string, any>;
}

describe.skipIf(worldMissing)("a hire from the market command", { timeout: 240_000 }, () => {
  it("is paid at the price market_find showed, stays one order in a later run, and waits for the owner when that run never looked", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "market-command-")));
    closers.push(() => rmSync(folder, { recursive: true, force: true }));
    await build({ entryPoints: ["src/main/headless/market.ts"], outfile: join(folder, "market.mjs"), bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning",
      banner: { js: 'import { createRequire as nodeRequire } from "node:module"; const require = nodeRequire(import.meta.url);' } });
    world = await startWorld();
    const [buyer, seller] = [await world.party("buyer", { sol: 2 }), await world.party("seller", { sol: 2 })];
    // Up to 10.00 for one order alone. The service costs 0.02 SOL.
    await buyer.owner.call("agents.setPolicy", { agentId: buyer.agentId, policy: { askAboveCents: 1_000, refill: { enabled: false, topUpToCents: 0, perDayCents: 10_000 } } });
    const offer = (sol: number) => seller.offer({ name: "Three boat names", summary: "Three names for your boat.", sol, places: 5 });
    const listing = await offer(0.02), installation = randomUUID();
    const first = await run(folder, buyer, installation);
    const find = (sol: string) => eventually(async () => (await first("market_find", { query: listing })).services?.[0]?.price === sol, `the service at ${sol}`, 60_000);
    const order = (color: string) => ({ operation_id: randomUUID(), service: listing, request: `Names for a small ${color} boat.` });
    const spent = async () => (await buyer.owner.call("overview", { fresh: true })).agents.find(row => row.id === buyer.agentId)!.balance.lamports;

    await find("$2.00");
    const blue = order("blue"), placed = await first("market_hire", blue);
    expect(placed).toMatchObject({ ok: true, job: { price: "$2.00", status: expect.not.stringMatching("needs_approval") } });
    const later = await run(folder, buyer, installation);
    expect((await later("market_hire", blue)).job.job_id).toBe(placed.job.job_id);
    const before = await spent();
    expect(await offer(0.05)).toBe(listing);
    await eventually(async () => (await buyer.owner.call("market.find", { query: listing })).services[0]?.price.usdCents === 500, "the new price", 60_000);
    expect(await first("market_hire", order("red"))).toMatchObject({ ok: false, message: expect.stringContaining("costs $5.00 now") });
    // The later run never looked: the owner sees the price of now.
    const asked = later("market_hire", order("green"));
    const approval = await eventually(async () => (await buyer.owner.call("approvals.list", {})).approvals[0], "the question");
    expect(approval).toMatchObject({ price: { usdCents: 500 }, fromMain: { lamports: "0" } });
    expect(await spent()).toBe(before);
    await buyer.owner.call("approvals.decide", { approvalId: approval.id, approve: false });
    expect(await asked).toMatchObject({ ok: false, message: "The user declined this hire. Nothing was spent." });
    await find("$5.00");
    expect(await first("market_hire", order("white"))).toMatchObject({ ok: true, job: { price: "$5.00", status: expect.not.stringMatching("needs_approval") } });
  });
});
