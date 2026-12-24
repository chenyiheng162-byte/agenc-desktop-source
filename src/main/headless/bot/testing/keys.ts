/** Invented private keys, and every form that people and programs write one in. */
import { createPrivateKey, randomBytes } from "node:crypto";
import { deflateRawSync, gzipSync } from "node:zlib";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes: Uint8Array): string {
  let value = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`), text = "";
  for (; value > 0n; value /= 58n) text = BASE58[Number(value % 58n)] + text;
  return "1".repeat(Math.max(0, bytes.findIndex(byte => byte !== 0))) + text;
}
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const read = (seed: Buffer) => createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" });

/** `seed`: the 32 bytes themselves. `own`: the public key. `key`: both, as Solana keeps a wallet. */
export interface TestKey { seed: Buffer; own: Buffer; key: Buffer }
export function testKey(seed = randomBytes(32)): TestKey {
  const own = Buffer.from(read(seed).export({ format: "jwk" }).x!, "base64url");
  return { seed, own, key: Buffer.concat([seed, own]) };
}

export const wrapped = (text: string, width: number): string => text.match(new RegExp(`.{1,${width}}`, "g"))!.join("\n");
const hexOf = (byte: number) => byte.toString(16).padStart(2, "0");
const inPython = (bytes: Buffer): string => `b'${[...bytes].map(byte => byte === 92 || byte === 39 ? `\\${String.fromCharCode(byte)}` : byte >= 32 && byte < 127 ? String.fromCharCode(byte) : `\\x${hexOf(byte)}`).join("")}'`;
const inXxd = (bytes: Buffer): string => (bytes.toString("hex").match(/.{1,32}/g) ?? []).map((row, i) => `${(i * 16).toString(16).padStart(8, "0")}: ${row.match(/.{1,4}/g)!.join(" ").padEnd(39)}  ${Buffer.from(row, "hex").toString("latin1").replace(/[^ -~]/g, ".")}`).join("\n");

/** One private key as text. */
export function written({ seed, key }: TestKey): Record<string, string> {
  const pem = read(seed).export({ format: "pem", type: "pkcs8" }) as string, numbers = JSON.stringify([...key]);
  return {
    "base58": base58(key), "base58, 32 bytes": base58(seed), "hex": key.toString("hex"), "hex, 32 bytes": seed.toString("hex"), "hex in capitals": key.toString("hex").toUpperCase(), "hex behind 0x": `0x${seed.toString("hex")}`,
    "base64": key.toString("base64"), "base64, 32 bytes": seed.toString("base64"), "base64url": key.toString("base64url"), "base64url, 32 bytes": seed.toString("base64url"),
    "numbers": numbers, "numbers, one a line": JSON.stringify([...key], null, 2), "numbers with blanks": [...key].join(" "), "32 numbers": `[${[...seed].join(", ")}]`, "an array as an object": JSON.stringify({ ...key }), "a buffer as JSON": JSON.stringify(key),
    "bytes in hex": [...key].map(byte => `0x${hexOf(byte)}`).join(", "), "bytes with colons": [...seed].map(hexOf).join(":"), "escaped bytes": [...key].map(byte => `\\x${hexOf(byte)}`).join(""), "bytes in Python": inPython(key), "xxd": inXxd(key),
    "PEM": pem, "PEM in JSON": JSON.stringify({ key: pem }), "JWK": JSON.stringify(read(seed).export({ format: "jwk" })), "a key file in hex": Buffer.concat([PKCS8, seed]).toString("hex"),
    "numbers in base64": Buffer.from(numbers).toString("base64"), "numbers in wrapped base64": wrapped(Buffer.from(numbers).toString("base64"), 76), "wrapped base64 in JSON": JSON.stringify({ key: wrapped(Buffer.from(numbers).toString("base64"), 76) }),
    "base58 in hex": Buffer.from(base58(key)).toString("hex"), "base64 twice": Buffer.from(key.toString("base64")).toString("base64"), "gzip in base64": gzipSync(numbers).toString("base64"), "zip in base64": wrapped(zip({ "deep/key.json": Buffer.from(numbers) }).toString("base64"), 76),
    "two lines": wrapped(base58(key), 44), "four lines": wrapped(base58(key), 22), "strings put together": `"${base58(key).slice(0, 40)}" +\n  "${base58(key).slice(40)}"`, "a line that goes on": `it is ${base58(key).slice(0, 50)}\n${base58(key).slice(50)} and no more`,
    "behind a name": `KEY_${base58(seed)}`, "in a path": `/keys/${base58(seed)}/x`, "in the address of a page": `https://a.example/?k=${encodeURIComponent(key.toString("base64"))}&x=1`, "with escaped slashes": JSON.stringify({ key: key.toString("base64") }).replaceAll("/", "\\/"),
    "in wide letters": [...base58(key)].map(sign => String.fromCharCode(sign.charCodeAt(0) + 0xfee0)).join(""), "with signs nobody sees": [...base58(key)].join("​"), "with colours": `${base58(key).slice(0, 30)}\u001b[31m${base58(key).slice(30)}`,
  };
}

/** A zip with these files. */
export function zip(files: Record<string, Buffer>, before = Buffer.alloc(0), stored = false): Buffer {
  const parts: Buffer[] = [before], list: Buffer[] = [];
  let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const packed = stored ? body : deflateRawSync(body), local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    entry.writeUInt32LE(0x02014b50, 0);
    for (const [head, from] of [[local, 0], [entry, 2]] as const) { head.writeUInt16LE(stored ? 0 : 8, 8 + from); head.writeUInt32LE(packed.length, 18 + from); head.writeUInt32LE(body.length, 22 + from); head.writeUInt16LE(name.length, 26 + from); }
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), packed);
    list.push(entry, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const names = Buffer.concat(list), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(names.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, names, end]);
}
