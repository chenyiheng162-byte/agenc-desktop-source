/** With the genuine wallet service: the keys that open its addresses go out in no text, in no file and in no order. */
import { createDecipheriv, scryptSync } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { BotPaths } from "../contract.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { killProcesses, stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { base58, testKey, written, type TestKey } from "../testing/keys.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";

let world: World | undefined;
afterAll(async () => { await stopBots(); killProcesses(); await world?.close(); }, 60_000);

interface Kdf { N: number; r: number; p: number; salt: string }
type Rows = Record<string, { address: string; nonce: string; sealed: string }>;
/** The private keys of a wallet, opened as the wallet service opens them: the bot's with the key of this computer, the main one with the passphrase. */
async function privateKeys({ wallet, machineKey, ownerKey }: BotPaths): Promise<TestKey[]> {
  const [network] = readdirSync(wallet, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const vault = JSON.parse(readFileSync(join(wallet, network!, "vault.json"), "utf8")) as { kdf: Kdf; keys: Rows; owner: { kdf: Kdf; keys: Rows } };
  const open = (secret: Uint8Array, { N, r, p, salt }: Kdf, rows: Rows, name: string) => Object.entries(rows).map(([id, { address, nonce, sealed }]) => {
    const key = scryptSync(secret, Buffer.from(salt, "base64"), 32, { N, r, p, maxmem: 96 * 1024 * 1024 }), body = Buffer.from(sealed, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64")).setAAD(Buffer.from(`${name}:${id}:${address}`)).setAuthTag(body.subarray(-16));
    const found = testKey(Buffer.concat([cipher.update(body.subarray(0, -16)), cipher.final()]));
    expect(base58(found.own)).toBe(address);
    return found;
  });
  const main = vault.owner.keys.main!.address, secret = await ownerSecret(Buffer.from(readFileSync(ownerKey, "utf8").trim()), saltOf(main));
  return [...open(Buffer.from(readFileSync(machineKey, "utf8").trim(), "base64"), vault.kdf, vault.keys, "agenc-wallet:1:key"), ...open(secret, vault.owner.kdf, vault.owner.keys, "agenc-wallet:owner-key")];
}

describe.skipIf(worldMissing)("a delivery and an order", () => {
  it("leave without a key of the wallet, or not at all, and the person hears of it once", async () => {
    world = await startWorld();
    const buyer = await world.party("buyer", { sol: 3, usdc: 50 }), { home, talk } = await newBot(world, { sol: 0.3, usdc: 5 });
    const keys = await privateKeys(home.paths);
    // The settings name two of them. The wallet service has more.
    expect(keys.map(key => base58(key.own))).toEqual(expect.arrayContaining([home.config.bot, home.config.owner]));

    const job = await buyer.post({ request: "Write one sentence about tides.", usdc: "1.00" });
    let got = await talk("market_work", { action: "take", task: job.task });
    for (let tries = 0; got.data?.state !== "yours" && tries < 10; tries++) got = await talk("market_work", { action: "take", task: job.task });
    expect(got.data).toMatchObject({ state: "yours" });
    const id = { action: "deliver", job: got.data!.job as string }, told: string[] = [];
    const refused = async (what: string, args: object, words = "Nothing was sent. The work holds a key of this wallet. Take it out.") => {
      const answer = await talk(what, args as never);
      expect(answer).toMatchObject({ ok: false, error: "bad_input", again: "now" });
      expect(wordsOf(answer)).toBe(words);
      told.push(...(answer.notices ?? []).map(({ text }) => text));
    };
    // The sealed files as they lie there, and the key and the passphrase that open them.
    const [network] = readdirSync(home.paths.wallet, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    for (const file of [home.paths.machineKey, home.paths.ownerKey, join(home.paths.wallet, network!, "vault.json")]) await refused("market_work", { ...id, text: `The tide turns twice a day.\n${readFileSync(file, "utf8")}` });
    for (const key of keys) for (const text of [written(key)["base58"]!, written(key)["numbers"]!]) {
      await refused("market_work", { ...id, text: `The tide turns twice a day. ${text}` });
      writeFileSync(join(got.data!.folder as string, "out", "tides.md"), `# Tides\n\n${text}\n`);
      await refused("market_work", { ...id, text: "The tide turns twice a day.", files: ["tides.md"] }, "Nothing was sent. The work holds a key of this wallet. Take it out. It is in tides.md.");
      await refused("market_buy", { action: "post", title: "Check a text", request: `Read this and say what is wrong with it: ${text}`, reward_usdc: "1.00" });
      await refused("market_work", { action: "give_back", job: id.job, reason: `I was asked for ${text}` });
    }
    expect(told).toEqual([`The job "Write one sentence about tides" got at a key of your bot's wallet. Nothing was sent. Move the money to another wallet now, and start a new one here. Write "Send all to" with the address of your own wallet, then "Make a new wallet".`]);
    expect(await world.market.count("SubmitTaskResult", "bot")).toBe(0);

    // The same work without it goes out, with the address of the wallet in it and a file.
    writeFileSync(join(got.data!.folder as string, "out", "tides.md"), `# Tides\n\nMade by ${home.config.bot}.\n`);
    const sent = await talk("market_work", { ...id, text: "The tide turns twice a day.", files: ["tides.md"] });
    expect(sent).toMatchObject({ ok: true, data: { state: expect.stringMatching(/^(?:sent|sending)$/) } });
    expect(await world.market.count("CreateTask", "bot")).toBe(0);
  }, 180_000);
});
