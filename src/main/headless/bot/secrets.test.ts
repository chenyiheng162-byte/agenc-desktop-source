import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotPaths } from "./contract.js";
import { newRecoveryCode } from "./owner/code.js";
import { botPaths, prepareFolders } from "./paths.js";
import { holdsKey, textsIn, type BotKeys } from "./secrets.js";
import { keysHere, makeKey, makeOwnerKey } from "./store/key.js";
import { writeWhole } from "./store/lines.js";
import { base58, testKey, wrapped, written, zip, type TestKey } from "./testing/keys.js";

const PROSE = "Here is the summary you asked for. It has three parts and a table.\n";
const within = (text: string) => `${PROSE.repeat(2)}${text}\n${PROSE}`;
const keysOf = (...own: TestKey[]): BotKeys => ({ addresses: own.map(key => key.own), secrets: [], texts: [] });

describe("a private key of the bot's wallet", () => {
  it("is found in every form it is written in, alone, in a text and in a file", () => {
    // Some begin with zeros, which are left out or counted apart in some forms.
    for (const seed of [undefined, undefined, undefined, Buffer.concat([Buffer.alloc(1), randomBytes(31)]), Buffer.concat([Buffer.alloc(2), randomBytes(30)])]) {
      const mine = testKey(seed), keys = keysOf(testKey(), mine);
      for (const [form, text] of Object.entries(written(mine))) {
        expect(holdsKey(text, keys), form).toBe(true);
        expect(holdsKey(within(text), keys), `${form}, in a text`).toBe(true);
        expect(holdsKey(Buffer.from(within(text)), keys), `${form}, in a file`).toBe(true);
      }
    }
  });

  it("counts only when it opens an address of this wallet", () => {
    for (let round = 0; round < 5; round++) {
      const mine = testKey(), keys = keysOf(mine), other = testKey();
      for (const [form, text] of Object.entries(written(other))) expect(holdsKey(within(text), keys), form).toBe(false);
      // An address, a signature and a digest look the same as a key.
      const others = [base58(mine.own), mine.own.toString("hex"), mine.own.toString("base64"), JSON.stringify([...mine.own]), base58(randomBytes(64)), randomBytes(64).toString("base64"), createHash("sha256").update("x").digest("hex"),
        // Something that says it is the key of this address and is not.
        base58(Buffer.concat([other.seed, mine.own])), JSON.stringify([...other.seed, ...mine.own]), base58(mine.key).slice(0, 40)];
      for (const text of others) { expect(holdsKey(within(text), keys), text).toBe(false); expect(holdsKey(Buffer.from(text), keys), text).toBe(false); }
      expect(holdsKey(Buffer.concat([other.seed, mine.own]), keys)).toBe(false);
    }
  });

  it("is found as bytes in a file, and in what a zip or a gzip holds", () => {
    const mine = testKey(), keys = keysOf(mine), { seed, key } = mine, text = Buffer.from(within(base58(seed)));
    const files: Record<string, Buffer> = {
      "64 bytes": key, "32 bytes": seed, "among others": Buffer.concat([randomBytes(5_000), key, randomBytes(700)]), "32 of 200 bytes": Buffer.concat([randomBytes(90), seed, randomBytes(78)]), "a text of two bytes a letter": Buffer.from(within(base58(key)), "utf16le"),
      gzip: gzipSync(text), "gzip with words behind it": Buffer.concat([gzipSync(text), Buffer.from("and more")]), "two gzips": Buffer.concat([gzipSync(PROSE), gzipSync(text)]), "gzip that was cut off": gzipSync(Buffer.concat([text, randomBytes(3_000)])).subarray(0, 2_000),
      "gzip in wrapped base64 in a text": Buffer.from(within(wrapped(gzipSync(text).toString("base64"), 76))), zip: zip({ "a.txt": Buffer.from(PROSE), "deep/b.txt": text }), "zip that is only a folder of files": zip({ key: seed }, undefined, true), "zip behind a program": zip({ "b.txt": text }, Buffer.from("#!/bin/sh\nexit\n")), "zip in a zip": zip({ "in.zip": zip({ "b.txt": text }) }),
      "name in a zip": zip({ [`${base58(seed)}.txt`]: Buffer.from(PROSE) }),
    };
    for (const [name, body] of Object.entries(files)) expect(holdsKey(body, keys), name).toBe(true);
    for (const body of [randomBytes(1_000), randomBytes(300_000), gzipSync(PROSE), zip({ "a.txt": Buffer.from(PROSE) }), gzipSync(text).subarray(0, 30), Buffer.from("PK\u0005\u0006".padEnd(40, "ÿ"), "latin1"), Buffer.alloc(0)]) expect(holdsKey(body, keys)).toBe(false);
  });

  it("is looked for in 20 MB in well under a second", () => {
    const mine = testKey(), line = "Row 12: the quick brown fox, 3.50 USDC, https://a.example/path/to/some-page?x=1, done.\n";
    const long = [Buffer.from(line.repeat(20 * 1024 * 1024 / line.length)), randomBytes(20 * 1024 * 1024), Buffer.from(randomBytes(15 * 1024 * 1024).toString("base64"))];
    const began = performance.now();
    for (const body of long) expect(holdsKey(body, keysOf(mine))).toBe(false);
    // Together they take about 0.8 s. The rest is for a computer with other work.
    expect(performance.now() - began).toBeLessThan(6_000);
    for (const body of long) expect(holdsKey(Buffer.concat([body, Buffer.from(`\n${base58(mine.key)}`)]), keysOf(mine))).toBe(true);
  }, 60_000);
});

describe("the keys of this computer", () => {
  let paths: BotPaths;
  beforeEach(() => { paths = botPaths(mkdtempSync(join(tmpdir(), "bot-keys-"))); prepareFolders(paths); });
  afterEach(() => rmSync(paths.home, { recursive: true, force: true }));
  /** The files of one wallet, as the wallet service writes them. */
  function wallet(at: BotPaths) {
    const main = testKey(), bot = testKey(), spare = testKey(), sealed = () => randomBytes(48).toString("base64");
    prepareFolders(at);
    mkdirSync(join(at.wallet, "mainnet"));
    const row = (key: TestKey) => ({ address: base58(key.own), nonce: randomBytes(12).toString("base64"), sealed: sealed() });
    const vault = { version: 2, keys: { "agent:1": row(bot), "agent:2": row(spare) }, owner: { keys: { main: row(main) } } };
    writeWhole(join(at.wallet, "mainnet", "vault.json"), JSON.stringify(vault, null, 2));
    writeWhole(at.config, JSON.stringify({ v: 1, bot: base58(bot.own), owner: base58(main.own) }));
    return { main, bot, spare, vault, machine: makeKey(at.machineKey), kept: makeOwnerKey(at.ownerKey) };
  }

  it("are those of every address in the wallet, also of one that was put aside", () => {
    const now = wallet(paths), before = wallet(botPaths(join(paths.home, "earlier", "2026-12-20T10-00-00-000Z"))), keys = keysHere(paths);
    for (const { main, bot, spare } of [now, before]) for (const key of [main, bot, spare]) expect(holdsKey(within(base58(key.key)), keys)).toBe(true);
    expect(holdsKey(within(base58(testKey().key)), keys)).toBe(false);
    for (const { main, bot } of [now, before]) expect(holdsKey(`${base58(main.own)} and ${base58(bot.own)}`, keys)).toBe(false);
  });

  it("are the key and the passphrase that AgenC made, in every form", () => {
    const now = wallet(paths), before = wallet(botPaths(join(paths.home, "earlier", "a"))), keys = keysHere(paths);
    for (const secret of [now.machine, now.kept, before.machine, before.kept]) {
      const bytes = Buffer.from(secret, "base64");
      for (const text of [secret, secret.slice(0, 43), bytes.toString("base64url"), bytes.toString("hex"), bytes.toString("hex").toUpperCase(), JSON.stringify([...bytes]), Buffer.from(secret).toString("base64"), Buffer.from(secret).toString("hex"), `KEY_${secret}`, wrapped(secret, 22), secret.replaceAll("/", "\\/")])
        expect(holdsKey(within(text), keys), text).toBe(true);
      expect(holdsKey(Buffer.concat([randomBytes(2_000), bytes]), keys)).toBe(true);
      expect(holdsKey(readFileSync(secret === now.machine ? paths.machineKey : paths.ownerKey), keys)).toBe(true);
      expect(holdsKey(within(secret.slice(0, 20)), keys)).toBe(false);
    }
  });

  it("are the sealed files of the wallet, whole or in part", () => {
    const { vault, main } = wallet(paths), sealed = randomBytes(90_000).toString("base64"), backup = `${JSON.stringify({ format: "agenc-wallet-backup", version: 1, createdAt: 1, network: "mainnet", main: base58(main.own), agents: 1, kdf: {}, nonce: "x", sealed })}\n`;
    writeWhole(join(paths.backups, "AgenC-ABCD-backup-2026-12-23.agencbackup"), backup);
    const keys = keysHere(paths), file = readFileSync(join(paths.wallet, "mainnet", "vault.json"), "utf8");
    for (const text of [file, JSON.stringify(vault), vault.keys["agent:1"].sealed, vault.owner.keys.main.sealed, Buffer.from(file).toString("base64"), wrapped(Buffer.from(file).toString("base64"), 76), backup, wrapped(sealed, 76), sealed.slice(0, 5_000), sealed.slice(-5_000), sealed.slice(50_000, 70_000), JSON.stringify({ text: backup })])
      expect(holdsKey(within(text), keys), text.slice(0, 80)).toBe(true);
    expect(holdsKey(gzipSync(backup), keys)).toBe(true);
    for (const text of ["agenc-wallet-backup is the format of a backup.", randomBytes(90_000).toString("base64")]) expect(holdsKey(within(text), keys)).toBe(false);
  });

  it("are the parts of an own connection that can be a key, and no plain word", () => {
    const own = "0f3b1c5e-1d2a-4b7e-9c55-invented";
    writeWhole(paths.connection, JSON.stringify({ url: `https://rpc.example/solana-mainnet-beta/?api-key=${own}` }));
    expect(holdsKey(`the key is ${own}`, keysHere(paths))).toBe(true);
    expect(holdsKey("It runs on solana-mainnet-beta. See https://rpc.example/solana-mainnet-beta/.", keysHere(paths))).toBe(false);
  });

  it("can be missing or damaged, and then the others still count", () => {
    expect(holdsKey(PROSE, keysHere(paths))).toBe(false);
    const { bot } = wallet(paths);
    writeWhole(paths.config, "{");
    writeWhole(paths.machineKey, "short\n");
    expect(holdsKey(base58(bot.key), keysHere(paths))).toBe(true);
  });
});

describe("a recovery code", () => {
  const NONE = keysOf();
  it("is found with its dashes, with blanks and with nothing between its groups", () => {
    const code = newRecoveryCode();
    for (const text of [code, code.toLowerCase(), code.replaceAll("-", ""), code.replaceAll("-", " "), `KEY_${code}`]) expect(holdsKey(within(`The code is ${text}.`), NONE), text).toBe(true);
    for (const text of [code.slice(0, -1) + (code.endsWith("7") ? "8" : "7"), "7f9c24e5-2f4b-4e0c-9d5b-1c2d3e4f5a6b", `${code}-ABCD`]) expect(holdsKey(text, NONE), text).toBe(false);
  });
  it("is none in bytes in hex, in rows of numbers, in words and in other names, however they are grouped", () => {
    const signs = (from: string, count: number) => Array.from(randomBytes(count), byte => from[byte % from.length]).join(""), small = "abcdefghijklmnopqrstuvwxyz";
    const others: Record<string, () => string> = {
      "a hex dump": () => randomBytes(64).toString("hex").match(/.{32}/g)!.map((row, i) => `000000${i}0: ${row.match(/.{4}/g)!.join(" ")}`).join("\n"), "numbers": () => Array.from({ length: 12 }, () => 1_000 + randomBytes(2).readUInt16LE() % 9_000).join(" "),
      "words": () => Array.from({ length: 9 }, () => signs(small, 4)).join(" "), "a digest": () => randomBytes(14).toString("hex"), "groups of hex": () => randomBytes(14).toString("hex").match(/.{4}/g)!.join("-"), "a name in both sizes": () => `aB${signs(small + small.toUpperCase() + "0123456789", 26)}`,
    };
    // One in a thousand has the check letters of a code all the same.
    for (const [name, make] of Object.entries(others)) for (let round = 0; round < 5_000; round++) { const text = make(); if (holdsKey(text, NONE)) expect.fail(`${name}: ${text}`); }
  });
  it("is none by chance: in a long list of other codes of this form some pass its check", () => {
    const letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ", other = () => Array.from(randomBytes(28), byte => letters[byte & 31]).join("").match(/.{4}/g)!.join("-");
    const list = Array.from({ length: 20_000 }, other).join("\n");
    expect(holdsKey(list, NONE)).toBe(false);
  });
});

it("takes every text out of the arguments of a call, the names of fields too", () => {
  expect(textsIn({ action: "hire", fields: { Topic: "tides", "Who reads it": "sailors" }, checks: ["one", "two"], reward_usdc: 5, files: [] })).toBe("action\nhire\nfields\nTopic\ntides\nWho reads it\nsailors\nchecks\n0\none\n1\ntwo\nreward_usdc\nfiles");
  for (const none of [undefined, null, 5, true, {}, []]) expect(textsIn(none)).toBe("");
});
