/** The release step signs latest-grok-linux.yml, and `agenc-market update` accepts exactly that file for exactly that archive. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BOT_CHANNEL_FILE, botArchiveName, generateSigningKey, main, targetForChannelFile } from "../scripts/desktop-update-signing.mjs";
import { releasePage } from "../src/main/headless/bot/package/package.fixture.js";
import { archiveName, CHANNEL_FILE, readRelease } from "../src/main/headless/bot/package/release.js";

let root: string, page: ReturnType<typeof releasePage>;
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), "agenc-bot-channel-"));
  page = releasePage();
  await page.listen();
});
afterEach(async () => { await page.close(); rmSync(root, { recursive: true, force: true }); });

const channel = (version: string, file: string, bytes: Buffer) => {
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  return `version: ${version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${file}\nsha512: ${sha512}\n`;
};

it("signs the archive's own channel file, which the installed copy reads", async () => {
  expect([BOT_CHANNEL_FILE, botArchiveName("0.1.39")]).toEqual([CHANNEL_FILE, archiveName("0.1.39")]);
  expect(targetForChannelFile(BOT_CHANNEL_FILE)).toBe("linux-grok");
  const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
  const key = join(root, "test.key"), archive = Buffer.from("an archive"), file = join(root, BOT_CHANNEL_FILE);
  writeFileSync(key, privateKeyPem, { mode: 0o600 });
  writeFileSync(join(root, archiveName("0.1.39")), archive);
  writeFileSync(file, channel("0.1.39", archiveName("0.1.39"), archive));
  const step = (...args: string[]) => main([...args, "--version", "0.1.39", file], { projectRoot: root });
  expect(await step("sign", "--key", key)).toBe(0);
  expect(await step("verify", "--public-key", publicKeyBase64, "--check-assets")).toBe(0);

  for (const name of [BOT_CHANNEL_FILE, BOT_CHANNEL_FILE + ".sig"]) page.files.set(`download/v0.1.39/${name}`, readFileSync(join(root, name)));
  const feed = { ...page.feed, signingPublicKey: publicKeyBase64 };
  expect(await readRelease(feed, "0.1.39")).toMatchObject({ version: "0.1.39", file: { url: "AgenC-Grok-0.1.39.tar.gz", size: archive.length } });
});

it("signs no other package and no other version under that name", async () => {
  const { privateKeyPem } = generateSigningKey();
  const key = join(root, "test.key"), bytes = Buffer.from("x"), file = join(root, BOT_CHANNEL_FILE);
  writeFileSync(key, privateKeyPem, { mode: 0o600 });
  for (const name of ["AgenC-0.1.39-linux-x86_64.AppImage", "AgenC-Grok-0.1.40.tar.gz", "AgenC-Grok-0.1.39-preview.tar.gz"]) {
    writeFileSync(join(root, name), bytes);
    writeFileSync(file, channel("0.1.39", name, bytes));
    await expect(main(["sign", "--key", key, "--version", "0.1.39", file], { projectRoot: root })).rejects.toThrow("does not belong to linux-grok release version 0.1.39");
  }
});
