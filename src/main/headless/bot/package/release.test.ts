import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { archiveOf, releasePage } from "./package.fixture.js";
import { archiveName, assertSpace, downloadArchive, readRelease, unpack } from "./release.js";

let root: string, page: ReturnType<typeof releasePage>;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "agenc-release-"));
  page = releasePage();
  await page.listen();
});
afterEach(async () => { await page.close(); rmSync(root, { recursive: true, force: true }); });

it("reads the newest signed release, follows the redirects and saves exactly that archive", async () => {
  const archive = archiveOf("0.1.40", root);
  page.publish("0.1.39", archiveOf("0.1.39", root));
  page.publish("0.1.40", archive);
  const release = await readRelease(page.feed);
  expect(release.version).toBe("0.1.40");
  expect((await readRelease(page.feed, "0.1.39")).version).toBe("0.1.39");
  const saved = join(root, "archive");
  expect(await downloadArchive(page.feed, release, saved)).toBe(createHash("sha256").update(archive).digest("hex"));
  expect(readFileSync(saved).equals(archive)).toBe(true);
  mkdirSync(join(root, "out"));
  await unpack(saved, join(root, "out"));
  expect(existsSync(join(root, "out/agenc-market/build.json"))).toBe(true);
});

it("takes nothing that the release key did not sign as this archive", async () => {
  const archive = archiveOf("0.1.40", root);
  page.publish("0.1.40", archive, { key: generateKeyPairSync("ed25519").privateKey });
  await expect(readRelease(page.feed)).rejects.toThrow("The release is not signed with the AgenC release key.");
  page.publish("0.1.40", archive, { describe: { url: "AgenC-0.1.40-linux-x86_64.AppImage" } });
  await expect(readRelease(page.feed)).rejects.toThrow("The signed release does not describe AgenC for Grok Bot.");
  page.publish("0.1.40", archive);
  await expect(readRelease(page.feed, "0.1.41")).rejects.toThrow("could not be read (HTTP 404)");
  page.files.set(`download/v0.1.40/${archiveName("0.1.40")}`, Buffer.concat([archive.subarray(0, -1), Buffer.from("x")]));
  await expect(downloadArchive(page.feed, await readRelease(page.feed), join(root, "a"))).rejects.toThrow("The download is not the signed file. Try again.");
});

it("says in plain words that a download was cut off or that nobody answered", async () => {
  const archive = archiveOf("0.1.40", root);
  page.publish("0.1.40", archive);
  const release = await readRelease(page.feed);
  page.respond((request, response) => {
    if (!request.url!.endsWith(".tar.gz") || !request.url!.startsWith("/file/")) return false;
    response.writeHead(200, { "content-length": archive.length });
    response.write(archive.subarray(0, 100), () => response.destroy());
    return true;
  });
  await expect(downloadArchive(page.feed, release, join(root, "a"))).rejects.toThrow("The download stopped (no connection). Try again.");
  await page.close();
  await expect(readRelease(page.feed)).rejects.toThrow("The release page could not be read (no connection). Check the connection and try again.");
});

it("says when the newest release has nothing for a Grok computer", async () => {
  await expect(readRelease(page.feed)).rejects.toThrow("The newest AgenC release has no package for Grok Bot. Try again later.");
});

it("stays on the protocol of the release page", async () => {
  page.publish("0.1.40", archiveOf("0.1.40", root));
  page.respond((_request, response) => { response.writeHead(302, { location: "https://127.0.0.1:1/elsewhere" }).end(); return true; });
  await expect(readRelease(page.feed)).rejects.toThrow("unsafe redirect");
});

it("asks for free space before it downloads", () => {
  assertSpace(root, 1);
  expect(() => assertSpace(root, 2 ** 50)).toThrow(/^The disk is nearly full\. AgenC needs \d+ MB of free space\.$/);
});
