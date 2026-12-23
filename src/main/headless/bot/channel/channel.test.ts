import { mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, type BotPaths } from "../contract.js";
import { botPaths, prepareFolders } from "../paths.js";
import { connectBot } from "./client.js";
import { serveChannel, type ChannelServer, type Handle } from "./server.js";

let paths: BotPaths;
let server: ChannelServer | null = null;
beforeEach(() => { paths = botPaths(mkdtempSync(join(tmpdir(), "bot-channel-"))); prepareFolders(paths); });
afterEach(async () => { await server?.close(); server = null; rmSync(paths.home, { recursive: true, force: true }); });

const echo: Handle = async (caller, method, params) => {
  if (method === "asks.list") throw new BotFailure("busy", "Not now.", "later", { why: "test" });
  if (method === "limits.get") throw new Error("a secret detail");
  return { method, params, role: caller.role };
};
const alive = () => writeFileSync(paths.alive, JSON.stringify({ pid: 1, at: Date.now(), version: "1" }));

describe("the channel", () => {
  it("answers over a private socket, and says nothing of what broke inside", async () => {
    server = await serveChannel(paths, echo);
    expect(statSync(paths.socket).mode & 0o777).toBe(0o600);
    const client = (await connectBot(paths, "owner"))!;
    expect(await client.call("events.since", { seq: 3 })).toEqual({ method: "events.since", params: { seq: 3 }, role: "owner" });
    await expect(client.call("asks.list", {})).rejects.toMatchObject({ error: "busy", again: "later", data: { why: "test" } });
    await expect(client.call("limits.get", {})).rejects.toMatchObject({ error: "failed", message: expect.not.stringContaining("secret") });
    expect(server.count("owner")).toBe(1);
    client.close();
    await client.closed;
    await vi.waitFor(() => expect(server!.count("owner")).toBe(0));
    await expect(client.call("status", {})).rejects.toMatchObject({ error: "starting" });
  });
  it("hands on what the wallet service refuses in its own words, because the owner can act on them", async () => {
    const refusals = [["NOT_ENOUGH_MONEY", "low_money", "There is not enough USDC in your main balance."], ["NETWORK", "offline", "The network could not be reached. Try again in a moment."],
      ["NOT_ALLOWED", "failed", "Review the restored work and grant this device permission first."]] as const;
    let next = 0;
    server = await serveChannel(paths, async () => { const [code, , message] = refusals[next++]!; throw new WalletClientError(code, message); });
    const client = (await connectBot(paths, "owner"))!;
    for (const [, error, message] of refusals) await expect(client.call("owner.read", { method: "overview", params: {} })).rejects.toMatchObject({ error, message });
    client.close();
  });
  it("lets a connector and a command do only what they are for", async () => {
    server = await serveChannel(paths, echo);
    const bot = (await connectBot(paths, "connector"))!;
    await expect(bot.call("asks.approve", { id: "a", quoteId: "q", secret: "s" })).rejects.toMatchObject({ error: "bad_input" });
    await expect(bot.call("limits.set", {} as never)).rejects.toMatchObject({ error: "bad_input" });
    await expect(bot.call("limits.off", {})).rejects.toMatchObject({ error: "bad_input" });
    expect(await bot.call("status", {})).toMatchObject({ role: "connector" });
    const cli = (await connectBot(paths, "cli"))!;
    await expect(cli.call("owner.run", {} as never)).rejects.toMatchObject({ error: "bad_input" });
    expect(await cli.call("limits.off", {})).toMatchObject({ role: "cli" });
    bot.close();
    cli.close();
  });
  it("finds nobody when nothing runs, and takes the place of a socket a kill left behind", async () => {
    expect(await connectBot(paths, "cli")).toBeNull();
    server = await serveChannel(paths, echo);
    await expect(serveChannel(paths, echo)).rejects.toMatchObject({ error: "busy" });
    await server.close();
    writeFileSync(paths.socket, "");
    await expect(serveChannel(paths, echo)).rejects.toThrow(/in the way/);
  });
  it("talks to nobody whose folder under the temporary folder is not its own", async () => {
    const deep = botPaths(join(paths.home, "deep".repeat(25)));
    expect(deep.run.startsWith(deep.home)).toBe(false);
    prepareFolders(deep);
    server = await serveChannel(deep, echo);
    const refused = { error: "failed", message: expect.stringMatching(/ belongs to somebody else\. AgenC does not use it\.$/) };
    try {
      (await connectBot(deep, "owner"))!.close();
      const other = vi.spyOn(process as { getuid(): number }, "getuid").mockReturnValue(process.getuid!() + 1);
      try { await expect(connectBot(deep, "owner")).rejects.toMatchObject(refused); } finally { other.mockRestore(); }
      renameSync(deep.run, deep.run + "-moved");
      symlinkSync(deep.run + "-moved", deep.run);
      await expect(connectBot(deep, "owner")).rejects.toMatchObject(refused);
    } finally { for (const folder of [deep.run, deep.run + "-moved"]) rmSync(folder, { recursive: true, force: true }); }
  });
  it("tells a chat or a window from before an update to start anew, and an older background part to stop", async () => {
    server = await serveChannel(paths, echo);
    const hello = (v: number, as = "connector") => new Promise<string>((resolve, reject) => {
      const socket = connect(paths.socket, () => socket.write(JSON.stringify({ hello: 1, as, v }) + "\n"));
      socket.once("data", part => { socket.destroy(); resolve(JSON.parse(part.toString()).e.message); });
      socket.once("error", reject);
    });
    expect(await hello(0)).toBe("AgenC was updated. Start a new chat to go on.");
    expect(await hello(0, "owner")).toBe("AgenC was updated. Close this window and open the AgenC screen again.");
    expect(await hello(99)).toMatch(/^Another version of AgenC is running\. Stop it: .*agenc-market stop$/);
  });
  it("ends a caller that does not say hello", async () => {
    server = await serveChannel(paths, echo);
    const socket = connect(paths.socket);
    const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
    socket.write('{"id":1,"m":"status","p":{}}\n');
    await closed;
  });
  it("says that the step is open when the background part stops in the middle", async () => {
    server = await serveChannel(paths, () => new Promise(() => {}));
    const client = (await connectBot(paths, "connector"))!;
    const call = client.call("status", {});
    await delay(50);
    const closing = server.close();
    // It may have been sent already: look first, never simply again.
    await expect(call).rejects.toMatchObject({ error: "unknown_outcome", again: "later" });
    await closing;
    server = null;
  });
  it("uses a private folder where sockets are refused, with the same answers", async () => {
    server = await serveChannel(paths, echo);
    alive();
    // The client looks for the socket at a place where there is none, as a program that may not open it does.
    const client = (await connectBot({ ...paths, socket: join(paths.run, "none.sock") }, "connector"))!;
    expect(await client.call("status", {})).toMatchObject({ role: "connector" });
    const many = await Promise.all(Array.from({ length: 5 }, () => client.call("tool.call", { name: "x", args: {}, call: "1", session: "s" })));
    expect(many).toHaveLength(5);
    await expect(client.call("asks.list", {})).rejects.toMatchObject({ error: "bad_input" });
    expect(server.count("connector")).toBe(1);
    client.close();
    await vi.waitFor(() => expect(readdirSync(paths.box)).toEqual([]), { timeout: 6_000 });
    expect(server.count("connector")).toBe(0);
  });
});
