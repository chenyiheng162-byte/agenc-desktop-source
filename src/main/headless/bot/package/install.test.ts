/** Install, update, go back and remove with the shipped command and a release page on this computer. Versions are invented. */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { takeLock } from "../background/lock.js";
import { UPDATED } from "../connector.js";
import { program } from "../testing/program.js";
import { lockHeld } from "./background.js";
import { archiveOf, releasePage, workingPackage, type Broken } from "./package.fixture.js";
import { placesIn, type Places } from "./places.js";
import { archiveName } from "./release.js";
import { inUse } from "./versions.js";

// Each of these starts programs of its own, and on a busy computer that takes its time.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let root: string, home: string, places: Places, page: ReturnType<typeof releasePage>;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-pack-")));
  home = join(root, "home with a space");
  mkdirSync(home);
  places = placesIn(home, undefined);
  page = releasePage();
  await page.listen();
});
afterEach(async () => {
  rmSync(join(places.state, "chat-is-open"), { force: true });
  if (existsSync(places.command)) command("stop");
  await page.close();
  rmSync(root, { recursive: true, force: true });
});

const env = () => ({ HOME: home, PATH: "/usr/bin:/bin", NODE_OPTIONS: process.env.NODE_OPTIONS ?? "" });
function command(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(places.command, args, { env: env(), cwd: root, encoding: "utf8", timeout: 60_000 });
  return { status, out: stdout + stderr };
}
/** The update asks the release page of this test, so this process has to stay free to answer. */
function wait(program: string, args: string[]): Promise<{ status: number | null; out: string }> {
  return new Promise(resolve => {
    const child = spawn(program, args, { env: env(), cwd: root, timeout: 60_000 });
    let out = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { out += chunk; });
    child.once("close", status => resolve({ status, out }));
  });
}
const update = (...args: string[]) => wait(places.command, ["update", ...args]);

function publish(version: string, broken?: Broken, tools?: string[]) {
  const archive = archiveOf(version, root, workingPackage(version, page.feed, broken, tools));
  page.publish(version, archive);
  return archive;
}
/** What the installer does before it hands over: the archive and its unpacked files in a folder of their own. */
async function install(version: string, slept = 0) {
  const archive = page.files.get(`download/v${version}/${archiveName(version)}`)!;
  const work = join(places.programs, ".download.test");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "archive"), archive);
  spawnSync("tar", ["-xzf", join(work, "archive"), "-C", work]);
  const digest = createHash("sha256").update(archive).digest("hex");
  const then = new Date(Date.now() - slept);
  utimesSync(work, then, then);
  try { return await wait(process.execPath, [join(work, "agenc-market/setup.mjs"), "install", work, digest]); }
  finally { rmSync(work, { recursive: true, force: true }); }
}
const lock = () => join(places.state, "run/lock.db");
async function start() {
  mkdirSync(join(places.state, "state"), { recursive: true, mode: 0o700 });
  writeFileSync(join(places.state, "config.json"), "{}");
  spawn(places.command, ["run"], { env: env(), detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 100 && !existsSync(join(places.state, "run/bot.sock")); i += 1) await pause(50);
  expect(lockHeld(lock())).toBe(true);
}
const starts = () => readFileSync(join(places.state, "starts.log"), "utf8").trim().split("\n");
const step = (state: string, op = "pay-1", at = Date.now()) => JSON.stringify({ seq: 1, at, key: op + state, type: "step", op, what: "pay", state }) + "\n";

it("installs, says how to connect, and changes nothing the second time", async () => {
  publish("0.1.39");
  const first = await install("0.1.39");
  // The bot that ran the installer reads this. Its last sentences say how it goes on in the chat.
  expect(first.out).toBe(`AgenC 0.1.39 is installed in ${places.programs}.

To finish the install, add this connector now, if it is not there yet:

  Name       AgenC Market
  Type       Command
  Command    ${places.command}
  Arguments  leave empty

If you cannot add it, the person does: Connect apps, Add a custom connector.
If something does not work, run: ${places.command} --check

Then tell the person that AgenC is ready and end your turn. Its tools are
there from their next message, such as "Show me two open jobs" or "What is
your wallet address?" The wallet is made then, by itself.
`);
  expect(first.status).toBe(0);
  expect(command("--version")).toEqual({ status: 0, out: "0.1.39\n" });
  expect(readdirSync(home).sort()).toEqual([".local"]);
  const before = spawnSync("ls", ["-laR", "--time-style=full-iso", places.programs], { encoding: "utf8" }).stdout;
  const again = await install("0.1.39");
  expect(again).toMatchObject({ status: 0, out: expect.stringMatching(/^AgenC 0\.1\.39 is already installed\. Nothing was changed\.\n\nTo finish the install, add this connector now/) });
  const after = spawnSync("ls", ["-laR", "--time-style=full-iso", places.programs], { encoding: "utf8" }).stdout;
  const files = (text: string) => text.split("\n").filter(line => !/ \.\.?$|lock\.sqlite|^total/.test(line));
  expect(files(after)).toEqual(files(before));
});

/** What a bot does with a file from the chat: compare its checksum, take the installer out of it, start that. */
async function fromFile(file: string, digest: string) {
  const temp = join(root, "taken-out");
  mkdirSync(temp, { recursive: true });
  spawnSync("tar", ["-xzf", file, "-C", temp, "agenc-market/setup.mjs"]);
  return wait(process.execPath, [join(temp, "agenc-market/setup.mjs"), "install-file", file, digest]);
}

it("installs a private version from a file, and the release over it, but not the other way round", async () => {
  const version = "0.1.39-preview.1", file = join(root, archiveName(version));
  const archive = archiveOf(version, root, workingPackage(version, null));
  const digest = createHash("sha256").update(archive).digest("hex");
  writeFileSync(file, archive);
  const no = { status: 1, out: "AgenC: The file does not have the checksum it should have. Nothing was changed.\n" };
  expect(await fromFile(file, "0".repeat(64))).toEqual(no);
  const damaged = Buffer.from(archive);
  damaged[damaged.length >> 1]! ^= 1;
  writeFileSync(join(root, "damaged.tar.gz"), damaged);
  expect(await wait(process.execPath, [join(root, "taken-out/agenc-market/setup.mjs"), "install-file", join(root, "damaged.tar.gz"), digest])).toEqual(no);
  expect(existsSync(places.programs)).toBe(false);

  const first = await fromFile(file, digest);
  expect(first).toEqual({ status: 0, out: expect.stringMatching(/^AgenC 0\.1\.39-preview\.1 is installed in .*\n\nTo finish the install, add this connector now/) });
  expect(readdirSync(places.programs).filter(name => name.startsWith("."))).toEqual([]);
  expect((await fromFile(file, digest)).out).toContain("AgenC 0.1.39-preview.1 is already installed. Nothing was changed.");
  expect(command("--help").out).not.toContain("agenc.ag");
  expect(await update()).toEqual({ status: 0, out: "This is a private version of AgenC, so there is no update for it. Nothing was changed.\n" +
    "The next version installs over it and keeps your wallet and its records.\n" });
  expect(page.asked).toEqual([]);

  await start();
  mkdirSync(join(places.state, "wallet"));
  publish("0.1.39");
  expect((await install("0.1.39")).out).toContain("AgenC 0.1.39 is installed and running.\nYour wallet and its records were not touched.");
  expect(starts()).toEqual([version, "0.1.39"]);
  expect(inUse(places)).toEqual({ current: "0.1.39", previous: version });
  expect(existsSync(join(places.state, "wallet"))).toBe(true);
  expect((await fromFile(file, digest)).out).toContain("AgenC 0.1.39 is installed. It is newer than this installer. Nothing was changed.");
  expect(inUse(places).current).toBe("0.1.39");
  // Back to the private version, and what it says then is true: `update` leads forward again.
  expect(await update("--back")).toEqual({ status: 0, out: expect.stringContaining(`AgenC 0.1.39 is kept. To use it again, run: ${places.command} update\n`) });
  expect((await update()).out).toContain("AgenC 0.1.39 is installed and running.");
  expect(starts()).toEqual([version, "0.1.39", version, "0.1.39"]);
});

it("installs nothing that does not start here", async () => {
  publish("0.1.39", "connector");
  expect(await install("0.1.39")).toEqual({ status: 1,
    out: "AgenC: Version 0.1.39 does not start on this computer: The connector of this version is broken. Nothing was changed.\n" });
  expect([existsSync(places.command), inUse(places).current]).toEqual([false, null]);
});

it("looks at the names in the archive before it unpacks one", async () => {
  const version = "0.1.39-preview.1", file = join(root, archiveName(version)), folder = join(root, "make-" + version);
  archiveOf(version, root, workingPackage(version, null));
  symlinkSync("/etc/passwd", join(folder, "agenc-market/link"));
  for (const names of [["agenc-market"], ["agenc-market/setup.mjs", "../damaged-by-hand"]]) {
    if (names.length > 1) { rmSync(join(folder, "agenc-market/link")); writeFileSync(join(root, "damaged-by-hand"), ""); }
    spawnSync("tar", ["-czPf", file, "-C", folder, ...names]);
    const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
    expect((await fromFile(file, digest)).out).toBe("AgenC: Unexpected file in the archive. Nothing was changed.\n");
  }
  expect(existsSync(places.programs)).toBe(false);
});

it("says that the wallet from before is still there", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  command("stop");
  // An update of the computer takes away what was installed, and keeps the files in the home folder.
  rmSync(places.programs, { recursive: true, force: true });
  rmSync(places.command);
  const again = (await install("0.1.39")).out;
  expect(again).toContain("Your wallet from before is still here, with its limits and records.\n");
  expect(again).toMatch(/such as "Show me two open jobs" or "What is\nyour wallet address\?"\n$/);
  expect(existsSync(join(places.state, "config.json"))).toBe(true);
});

it.each(["as copies", "not at all", "without the right to run them"])("installs again when a replaced computer brings the links back %s", async how => {
  publish("0.1.38");
  await install("0.1.38");
  publish("0.1.39");
  await install("0.1.39");
  await start();
  command("stop");
  const links = [places.current, places.previous, places.node, places.command];
  if (how === "without the right to run them") chmodSync(join(places.programs, "0.1.39/agenc-market"), 0o600);
  else for (const link of links) {
    if (how === "as copies") spawnSync("cp", ["-rL", link, link + ".copy"]);
    rmSync(link);
    if (how === "as copies") spawnSync("mv", [link + ".copy", link]);
  }
  if (how === "as copies") expect(command("--version")).toEqual({ status: 1, out: "AgenC is not complete on this computer. Install it again, your wallet is kept.\n" });
  expect((await install("0.1.39")).out).toMatch(/^AgenC 0\.1\.39 is (?:installed in|repaired)/);
  expect(command("--version").out).toBe("0.1.39\n");
  expect(links.every(link => lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ?? link === places.previous)).toBe(true);
  expect(readdirSync(places.programs).filter(name => name.startsWith("."))).toEqual([]);
  expect(command("remove").status).toBe(0);
  expect([existsSync(places.programs), existsSync(places.command)]).toEqual([false, false]);
});

it("goes on after the computer slept in the middle of it", async () => {
  publish("0.1.39");
  mkdirSync(join(places.programs, ".download.old"), { recursive: true });
  const yesterday = new Date(Date.now() - 86_400_000);
  utimesSync(join(places.programs, ".download.old"), yesterday, yesterday);
  expect(await install("0.1.39", 3 * 3600_000)).toMatchObject({ status: 0, out: expect.stringContaining("AgenC 0.1.39 is installed") });
  expect(readdirSync(places.programs).filter(name => name.startsWith("."))).toEqual([]);
});

it("says a refusal of the system in words", async () => {
  publish("0.1.39");
  await install("0.1.39");
  publish("0.1.40");
  chmodSync(places.programs, 0o500);
  const said = await update();
  chmodSync(places.programs, 0o700);
  expect(said).toEqual({ status: 1, out: expect.stringMatching(/^(?:Getting AgenC 0\.1\.40\. This takes a minute\.\n)?AgenC: This computer does not let AgenC change its files in your home folder\.\n$/) });
  expect(command("--version").out).toBe("0.1.39\n");
});

it("leaves a newer version alone, and repairs a damaged one", async () => {
  publish("0.1.39");
  publish("0.1.40");
  await install("0.1.40");
  expect((await install("0.1.39")).out).toMatch(/^AgenC 0\.1\.40 is installed\. It is newer than this installer\. Nothing was changed\.\n/);
  rmSync(join(places.programs, "0.1.40/service.mjs"));
  expect((await install("0.1.40")).out).toMatch(/^AgenC 0\.1\.40 is repaired\. Your wallet and its records were not touched\.\n/);
  expect(existsSync(join(places.programs, "0.1.40/service.mjs"))).toBe(true);
});

it("puts no older version in the place of a newer one, also when that one lost its command or a file", async () => {
  publish("0.1.39");
  publish("0.1.40");
  await install("0.1.40");
  rmSync(places.command);
  expect((await install("0.1.39")).out).toMatch(/^AgenC 0\.1\.40 is installed\. It is newer than this installer\. Only its command was put in place again\.\n/);
  expect(command("--version").out).toBe("0.1.40\n");
  rmSync(join(places.programs, "0.1.40/service.mjs"));
  expect(await install("0.1.39")).toEqual({ status: 1, out: "The package is incomplete: service.mjs is missing.\n" +
    "AgenC 0.1.40 is installed, and this installer is older. Nothing was changed. Run the installer of AgenC 0.1.40 or a newer one.\nYour wallet and its records were not touched.\n" });
  expect([inUse(places).current, existsSync(join(places.programs, "0.1.39"))]).toEqual(["0.1.40", false]);
  expect((await install("0.1.40")).out).toMatch(/^AgenC 0\.1\.40 is repaired\./);
});

it("answers a connector with an empty environment", async () => {
  publish("0.1.39");
  await install("0.1.39");
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n";
  const bot = spawnSync(places.command, [], { env: {}, input, encoding: "utf8", timeout: 20_000 });
  expect(bot.stderr).toBe("");
  expect(JSON.parse(bot.stdout).result.serverInfo.version).toBe("0.1.39");
});

/** A chat with a connector, started as Grok starts it. Its wallet folder is closed, so every call is answered and nothing else starts. */
async function chat(...[start = places.command, ...args]: string[]) {
  const child = spawn(start, args, { env: { ...env(), AGENC_MARKET_HOME: join(root, "closed") }, cwd: root, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map<number, (result: any) => void>(), ended = new Promise<number | null>(resolve => child.once("close", resolve));
  createInterface({ input: child.stdout }).on("line", line => { const { id, result } = JSON.parse(line); waiting.get(id)?.(result); });
  let calls = 0;
  const ask = (method: string, params: object) => new Promise<any>((resolve, reject) => {
    waiting.set(++calls, resolve);
    void ended.then(code => reject(new Error(`The connector ended with ${code}.`)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: calls, method, params }) + "\n");
  });
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  return { ended, close: () => { child.stdin.end(); return ended; },
    /** Whether the answer to a call says that this connector was replaced. */
    says: async () => (await ask("tools/call", { name: "market_status", arguments: {} })).content[0].text.endsWith(`\n${UPDATED}`) as boolean };
}

it("ends an open connector with its next answer when another version is in use, and none that is in use or that nobody replaced", async () => {
  mkdirSync(join(root, "closed"), { mode: 0o500 });
  const genuine = readFileSync(await program(), "utf8");
  const get = async (version: string, how: (version: string) => Promise<{ out: string }>) => {
    page.publish(version, archiveOf(version, root, { ...workingPackage(version, page.feed), "agenc-market.mjs": genuine }));
    expect((await how(version)).out).toContain(`AgenC ${version} is installed`);
  };
  await get("0.1.39", install);
  const [first, quiet, own] = [await chat(), await chat(), await chat(process.execPath, await program())];
  expect(await first.says()).toBe(false);
  await get("0.1.40", () => update());
  expect([await first.says(), await first.ended]).toEqual([true, 0]);
  // Grok starts it again by itself, and that one belongs to the new version.
  const next = await chat(), asked = await chat(join(places.programs, "0.1.39/agenc-market"));
  expect(await next.says()).toBe(false);
  // Back to the version of a chat that asked nothing meanwhile.
  expect((await update("--back")).out).toContain("AgenC 0.1.39 is in use again.");
  expect([await next.says(), await next.ended, await quiet.says()]).toEqual([true, 0, false]);
  await get("0.1.41", () => update());
  await get("0.1.42", () => update());
  expect(existsSync(join(places.programs, "0.1.39"))).toBe(false);
  // Not from the installer, and started from a folder that was not in use: nobody replaced these two.
  expect([await own.says(), await asked.says()]).toEqual([false, false]);
  const last = await chat(), link = (version: string) => { rmSync(places.current); symlinkSync(version, places.current); };
  link("0.1.50");
  expect(await last.says()).toBe(false);
  link("0.1.41");
  writeFileSync(join(places.programs, "change.json"), "{}");
  expect(await last.says()).toBe(false);
  rmSync(join(places.programs, "change.json"));
  expect([await last.says(), await last.ended]).toEqual([true, 0]);
  // Its own folder is gone, and it still ends well.
  expect([await quiet.says(), await quiet.ended]).toEqual([true, 0]);
  for (const chat of [own, asked]) expect(await chat.close()).toBe(0);
}, 120_000);

it("updates a running copy, keeps the version before and the wallet folder, and goes back on request", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  mkdirSync(join(places.state, "wallet/mainnet"), { recursive: true });
  writeFileSync(join(places.state, "wallet/mainnet/vault.json"), "invented");
  expect(await update()).toEqual({ status: 0, out: "AgenC 0.1.39 is the newest version. Nothing was changed.\n" });
  publish("0.1.40");
  expect(await update()).toEqual({ status: 0, out: `Getting AgenC 0.1.40. This takes a minute.
AgenC 0.1.40 is installed and running.
Your wallet and its records were not touched.
AgenC 0.1.39 is kept. To go back, run: ${places.command} update --back
` });
  expect(starts()).toEqual(["0.1.39", "0.1.40"]);
  expect(inUse(places)).toEqual({ current: "0.1.40", previous: "0.1.39" });
  expect(readFileSync(join(places.state, "wallet/mainnet/vault.json"), "utf8")).toBe("invented");
  expect((await update("--back")).out).toBe(`AgenC 0.1.39 is in use again and running.
Your wallet and its records were not touched.
AgenC 0.1.40 is kept. To use it again, run: ${places.command} update
`);
  expect(starts()).toEqual(["0.1.39", "0.1.40", "0.1.39"]);
  expect(lockHeld(lock())).toBe(true);
});

/** As the first tool of a chat leaves it: AgenC made the passphrase and keeps it. */
function chatWallet(): string[] {
  const files = ["config.json", "secret/owner.key", "secret/machine.key", "wallet/mainnet/vault.json"].map(name => join(places.state, name));
  for (const file of files) { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, `invented ${file}`, { mode: 0o600 }); }
  return files;
}

it("updates a wallet of the chat with all its keys, and goes back only to a version that can use it", async () => {
  publish("0.1.38", undefined, ["market_open_tasks", "market_status"]);
  await install("0.1.38");
  publish("0.1.39");
  await install("0.1.39");
  await start();
  const files = chatWallet(), before = files.map(file => readFileSync(file, "utf8"));
  expect(await update("--back")).toEqual({ status: 1,
    out: "AgenC 0.1.38 is from before a wallet could be decided about in the chat. It could not use the one that is here.\nNothing was changed.\n" });
  expect(inUse(places)).toEqual({ current: "0.1.39", previous: "0.1.38" });
  publish("0.1.40");
  expect((await update()).out).toContain("AgenC 0.1.40 is installed and running.");
  expect((await update("--back")).out).toContain("AgenC 0.1.39 is in use again and running.");
  expect(starts()).toEqual(["0.1.39", "0.1.40", "0.1.39"]);
  expect(files.map(file => readFileSync(file, "utf8"))).toEqual(before);
  expect(command("remove").out).toContain(`Your wallet was not deleted. It stays in ${places.state}\n`);
  expect(files.map(file => readFileSync(file, "utf8"))).toEqual(before);
});

it.each(["the chat", "the AgenC screen"])("says where a paid job waits for the person: %s", async where => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  if (where === "the chat") chatWallet();
  publish("0.1.40");
  mkdirSync(join(places.state, "wallet"), { recursive: true });
  for (const [word, chat, screen] of [
    ["decision", "A paid job waits for a decision of the person. market_status names it.", "A paid job waits for a decision on the AgenC screen."],
    ["restoreConsent", "The restored wallet waits for a yes. market_work with action next asks for it.", "The restored wallet waits for a yes. Open the AgenC screen first."],
    ["working", "The bot has a paid job in hand.", "The bot has a paid job in hand."],
  ] as const) {
    writeFileSync(join(places.state, "wallet/job"), word);
    expect((await update()).out).toBe(`${where === "the chat" ? chat : screen}\nNothing was changed. Run this again when it is done.\n`);
  }
});

it("does not update in the middle of a job or while a payment is open", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  publish("0.1.40");
  const job = join(places.state, "wallet/job");
  mkdirSync(dirname(job), { recursive: true });
  writeFileSync(job, "working");
  page.asked.length = 0;
  expect(await update()).toEqual({ status: 1, out: "The bot has a paid job in hand.\nNothing was changed. Run this again when it is done.\n" });
  writeFileSync(job, "a word of a later version");
  expect((await update()).out).toBe("AgenC could not read whether a job or payment is open.\nNothing was changed. Try again in a minute. If it stays so, run the AgenC installer again.\n");
  expect(page.asked.filter(path => path.endsWith(".tar.gz"))).toEqual([]);
  rmSync(job);
  const events = join(places.state, "state/events.jsonl");
  appendFileSync(events, step("begun"));
  expect((await update()).out).toBe("A payment on the marketplace is not confirmed yet.\nNothing was changed. Run this again when it is done.\n");
  appendFileSync(events, step("done"));
  // A payment that begins while the background part ends.
  writeFileSync(join(places.state, "late.json"), step("begun", "pay-2"));
  expect((await update()).out).toContain("A payment on the marketplace is not confirmed yet.");
  expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
  expect(starts()).toEqual(["0.1.39", "0.1.39"]);
  expect(lockHeld(lock())).toBe(true);
  appendFileSync(events, step("done", "pay-2"));
  // One that was cut off long ago never gets an end. The wallet's own reader knows what became of it.
  appendFileSync(events, step("begun", "pay-3", Date.now() - 11 * 60_000) + step("unknown", "pay-4", Date.now() - 86_400_000));
  expect((await update()).out).toContain("AgenC 0.1.40 is installed and running.");
});

it("keeps the old version when the new one does not start", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  publish("0.1.40", "connector");
  expect(await update()).toEqual({ status: 1, out: `Getting AgenC 0.1.40. This takes a minute.
AgenC 0.1.40 did not start: The connector of this version is broken.
AgenC 0.1.39 is in use again.
Your wallet and its records were not touched.
` });
  // A wallet service without the owner's lock would only be noticed when somebody sets up a wallet.
  publish("0.1.40", "old service");
  expect((await update()).out).toContain("AgenC 0.1.40 did not start: Its wallet service does not fit it.\n");
  expect(starts()).toEqual(["0.1.39"]);
  publish("0.1.41", "run");
  expect(await update()).toEqual({ status: 1, out: `Getting AgenC 0.1.41. This takes a minute.
AgenC 0.1.41 did not start: The wallet service of this version does not open.
AgenC 0.1.39 is in use again.
Your wallet and its records were not touched.
` });
  expect(starts()).toEqual(["0.1.39", "0.1.41", "0.1.39"]);
  expect(inUse(places)).toEqual({ current: "0.1.39", previous: null });
  expect(lockHeld(lock())).toBe(true);
});

it("recognizes the lock of the background part", async () => {
  const file = join(root, "lock.db");
  expect(lockHeld(file)).toBe(false);
  const release = takeLock(file)!;
  expect(lockHeld(file)).toBe(true);
  release();
  expect(lockHeld(file)).toBe(false);
  takeLock(file)!();
});

it("leaves the old version working after a broken download", async () => {
  publish("0.1.39");
  await install("0.1.39");
  const archive = publish("0.1.40");
  page.respond((request, response) => {
    if (!request.url!.startsWith("/file/") || !request.url!.endsWith(".tar.gz")) return false;
    response.writeHead(200, { "content-length": archive.length });
    response.write(archive.subarray(0, 5000), () => response.destroy());
    return true;
  });
  const cut = await update();
  expect(cut.status).toBe(1);
  expect(cut.out).toBe("Getting AgenC 0.1.40. This takes a minute.\nAgenC: The download stopped (no connection). Try again.\n");
  expect(command("--version").out).toBe("0.1.39\n");
  expect(readdirSync(places.programs).sort()).toEqual(["0.1.39", "current", "lock.sqlite", "node"]);
  page.respond(undefined);
  expect((await update()).out).toContain("AgenC 0.1.40 is installed.");
});

it("removes the program and says where the wallet stays", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  const job = join(places.state, "wallet/job");
  mkdirSync(dirname(job), { recursive: true });
  writeFileSync(job, "working");
  expect(command("remove")).toEqual({ status: 1, out: `The bot has a paid job in hand.
Nothing was removed. Finish it first, or it can cost you money.
To remove AgenC all the same, run: ${places.command} remove --with-open-work
` });
  expect(lockHeld(lock())).toBe(true);
  rmSync(job);
  // An order whose price is held does not keep an update waiting, but nobody brings the money back without the program.
  const held = join(places.state, "wallet/held");
  writeFileSync(held, "ordered");
  expect(await update()).toEqual({ status: 0, out: "AgenC 0.1.39 is the newest version. Nothing was changed.\n" });
  expect(command("remove").out).toContain("The price of an order is held on the marketplace. It can only come back while AgenC is installed.\nNothing was removed.");
  rmSync(held);
  expect(command("remove")).toEqual({ status: 0, out: `AgenC was removed from this computer.
Your wallet was not deleted. It stays in ${places.state}
Install AgenC again to use it. It exists only on this computer unless you made a backup.
In Grok Bot, open Connect apps and remove the connector AgenC Market.
` });
  expect(lockHeld(lock())).toBe(false);
  expect(existsSync(places.programs)).toBe(false);
  expect(existsSync(places.command)).toBe(false);
  expect(existsSync(join(places.state, "wallet"))).toBe(true);
});

it("is not started again by an open chat while it is updated or removed", async () => {
  publish("0.1.39");
  await install("0.1.39");
  await start();
  writeFileSync(join(places.state, "chat-is-open"), "");
  publish("0.1.40");
  expect((await update()).out).toContain("AgenC 0.1.40 is installed and running.");
  await pause(500);
  expect(starts()).toEqual(["0.1.39", "0.1.40"]);
  expect(command("remove").status).toBe(0);
  await pause(500);
  expect(starts()).toEqual(["0.1.39", "0.1.40"]);
  expect(lockHeld(lock())).toBe(false);
  expect(existsSync(places.programs)).toBe(false);
});

it("does not speak of a wallet that nobody set up", async () => {
  publish("0.1.39");
  await install("0.1.39");
  expect(command("remove").out).toContain("There is no AgenC wallet on this computer.\n");
  await install("0.1.39");
  mkdirSync(join(places.state, "wallet/mainnet"), { recursive: true });
  expect(command("remove").out).toContain(`No wallet was set up here. The folder ${places.state} stays.\n`);
  expect(existsSync(join(places.state, "wallet/mainnet"))).toBe(true);
});

it("finds Node.js again when the one it was installed with is gone", async () => {
  publish("0.1.39");
  await install("0.1.39");
  rmSync(places.node);
  symlinkSync("/nowhere/node", places.node);
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const found = spawnSync(places.command, ["--version"], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
  expect(found.stdout).toBe("0.1.39\n");
  expect(readlinkSync(places.command)).toBe(join(places.current, "agenc-market"));
});
