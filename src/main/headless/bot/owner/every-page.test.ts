/**
 * Every page of the owner's screen, from the genuine program, in the sizes a phone gives: 84 x 24, 46 x 30 (held upright) and the
 * smallest, 60 x 18. Each one is looked at: it fits, no line is cut, there is no long dash, and no address stands there before
 * the passphrase.
 *
 *   AGENC_PAGES=<file> npx vitest run src/main/headless/bot/owner/every-page.test.ts --project files
 *
 * also writes all of them into that file, to be read, and into `<file>.json` as a terminal gets them, with their colours.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { LimitsInput } from "../contract.js";
import { hand, take, worker } from "../buy/testing.js";
import { MODULES } from "../registry.js";
import { startBot, stopBots } from "../testing/bot.js";
import { eventually, sampleLimits, startWorld, TEST_PASSPHRASE, worldMissing, type World } from "../testing/world.js";
import { Home } from "./home.js";
import { Ui, type Status } from "./pages.js";
import { start } from "./start.js";
import { Talk } from "./talk.js";
import { channelOf } from "./testing/desk.js";
import { buildPrograms, Computer, Seat, walletService, type Person } from "./testing/person.js";
import { markRestored } from "./testing/restored.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });

const PASS = "correct Horse battery 9";
const UNSEEN = "Write nothing to your bot while the code stands here: it can see this screen.";
const SIZES = [[84, 24], [46, 30], [60, 18]] as const;
/** The smallest one is only checked. */
const WRITTEN = 2;
const ADDRESS = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const book: string[] = [];
/** What the program wrote to draw a page anew. */
const drawn: { name: string; columns: number; rows: number; part: string; text: string }[] = [];
let count = 0;
/** The page as it stands there, and whether a person can read all of it. `address`: the passphrase was typed for it. */
function keep(name: string, seat: Person | Seat, part: string, written: boolean, address: boolean): void {
  const { columns, rows } = seat.glass;
  const lines = seat.glass.lines();
  const where = `${name}, ${columns} x ${rows}${part}:\n${lines.join("\n")}`;
  expect(lines, where).toHaveLength(rows);
  expect(seat.text, where).not.toContain("too small");
  expect(seat.text, where).not.toMatch(/[–—]/);
  expect(lines[0], where).toMatch(/Wallet: \w/);
  // The help under every page is a whole sentence.
  expect(lines.filter((line) => line !== "").at(-1), where).toMatch(/[.]$/);
  if (!address) expect(seat.text, where).not.toMatch(ADDRESS);
  if (written) book.push(`${"-".repeat(3)} ${columns} x ${rows}${part}`, `+${"-".repeat(columns)}+`, ...lines.map((line) => `|${line.padEnd(columns)}|`), `+${"-".repeat(columns)}+`, "");
}
/** One page in every size, with all parts of a long one. It is back in the first size after it. */
async function page(seat: Person | Seat, name: string, words: string | RegExp, { address = false, once = false } = {}): Promise<void> {
  book.push(`${"=".repeat(20)} ${String(count += 1).padStart(2, "0")}. ${name}`, "");
  for (const [index, [columns, rows]] of SIZES.entries()) {
    if (once && index > 0) break;
    const from = seat.raw.length;
    // A terminal says nothing about a size that is the same as before, so its program would draw nothing anew.
    const resize = !once && (seat instanceof Seat || seat.glass.columns !== columns || seat.glass.rows !== rows);
    if (resize) seat.resize(columns, rows);
    await seat.see(words, 90_000);
    // A terminal can deliver the title and the last row in separate chunks.
    // On resize the UI redraws every row. Wait for that frame, then keep every assertion below.
    if (resize && !(seat instanceof Seat)) await eventually(() => {
      const frame = seat.raw.slice(from);
      const last = frame.lastIndexOf(`\x1b[${rows};1H`);
      return last >= 0 && frame.includes("\x1b[K", last);
    }, `last row at ${columns} by ${rows}`, 5_000);
    const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
    keep(name, seat, parts > 1 ? `, part 1 of ${parts}` : "", index < WRITTEN, address);
    if (!once) drawn.push({ name, columns, rows, part: parts > 1 ? `1 of ${parts}` : "", text: seat.raw.slice(from) });
    for (let part = 2; part <= parts; part += 1) {
      await wait(450);
      seat.send(" ");
      await seat.see(`(${part}/${parts})`);
      keep(name, seat, `, part ${part} of ${parts}`, index < WRITTEN, address);
    }
  }
  if (once) return;
  seat.resize(...SIZES[0]);
  await seat.see(words);
}

let world: World | undefined;
let ui: Ui | undefined;
afterEach(async () => {
  ui?.close();
  await stopBots();
  await world?.close();
  world = ui = undefined;
});
afterAll(() => {
  if (process.env.AGENC_PAGES) writeFileSync(`${process.env.AGENC_PAGES}.json`, JSON.stringify(drawn));
  if (process.env.AGENC_PAGES) writeFileSync(process.env.AGENC_PAGES, `Every page of the owner's screen, as it stands in a window of 84 x 24 and in one of 46 x 30.\nMade by src/main/headless/bot/owner/every-page.test.ts from the program itself. All money and addresses are invented.\n\n${book.join("\n")}\n`);
});

describe.skipIf(walletService === null)("every page of a first evening, without a network", () => {
  it("fits, is not cut, and names no address before the passphrase", async () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-pages-"));
    const programs = buildPrograms(base);
    const computer = new Computer(base, programs);
    Object.assign(computer.env, { LC_CTYPE: "C.UTF-8" });
    const person = computer.person(["--here"], { columns: 84, rows: 24 });
    let other: Person | undefined;
    const next = new Computer(base, programs);
    try {
      await page(person, "First start", "Set up the wallet for your bot");
      await person.choose("1");
      await page(person, "A new passphrase", "Your passphrase, first time");
      await person.enter("short");
      await page(person, "A new passphrase that is too short", "That was too short.");
      await person.enter(PASS);
      await page(person, "The new passphrase once more", "Your passphrase, second time");
      await person.enter("correct horse battery 9");
      await page(person, "The two were not the same", "The two were not the same.");
      await person.enter(PASS);
      await person.see("Your passphrase, second time");
      await person.enter(PASS);
      await page(person, "The wallet is being saved", "Not saved yet.", { once: true });
      await page(person, "Saved: the addresses and what to send", "Saved. Your wallet is ready.", { address: true });
      await person.choose(" ");
      await page(person, "Backup, none yet", "No backup yet.");
      await person.choose("1");
      await page(person, "The recovery code", "Your recovery code");
      // The file goes through the chat. So whoever is in the chat must not see the code as well.
      expect(person.prose).toContain(UNSEEN);
      const code = person.text.match(/[0-9A-Z]{4}(?: {2}[0-9A-Z]{4}){2,3}/g)!.join("  ").split(/\s+/).join("-");
      await person.choose("1");
      // Nobody types back what was made a moment ago.
      await page(person, "The passphrase for the backup", "Make the backup");
      await person.enter("not my passphrase");
      await page(person, "A wrong passphrase", "That is not your passphrase.");
      await person.enter(PASS);
      await page(person, "Get the backup onto the phone", "Now get the file off this computer");
      const file = readdirSync(join(computer.home, "backups")).find((name) => name.endsWith(".agencbackup"))!;
      await person.choose("1");
      await page(person, "The backup is safe", "Your backup is safe");
      await person.choose(" ");
      await page(person, "Home, nothing waits, no connection", "Nothing waits for you.");
      await person.choose("4");
      await page(person, "Backup, there is a safe one", "Your backup is up to date");
      await person.choose("b");
      await person.see("Nothing waits for you.");
      await person.choose("3");
      await page(person, "Money, no connection", "What the bot's wallet holds");
      await person.choose("1");
      await person.see("Your bot needs USDC");
      await person.choose("1");
      await person.see("How much USDC?");
      await person.enter("5");
      await page(person, "Sending money, no connection", "The network could not be reached.");
      await person.choose("b");
      await person.see("What the bot's wallet holds", 60_000);
      await person.choose("4");
      await page(person, "Where to send money, before the passphrase", "only after your passphrase");
      await person.enter(PASS);
      await page(person, "Where to send money", "Send a small amount first", { address: true });
      await person.choose("1");
      await person.see("Press any key");
      keep("Where to send money, as a code", person, "", false, true);
      book.push(`${"=".repeat(20)} ${String(count += 1).padStart(2, "0")}. Where to send money, as a code for a camera`, "");
      for (const [columns, rows] of SIZES.slice(0, WRITTEN)) {
        if (person.glass.columns !== columns) person.resize(columns, rows);
        await person.see("Press any key");
        keep("Where to send money, as a code", person, "", true, true);
      }
      person.resize(...SIZES[0]);
      await person.see("Press any key");
      await person.choose(" ");
      await person.see("Send a small amount first");
      await person.choose("b");
      await person.see("What the bot's wallet holds", 60_000);
      await person.choose("b");
      await person.see("Your bot in AgenC Market", 60_000);
      await person.choose("5");
      await page(person, "More", "These are needed rarely");
      await person.choose("2");
      await page(person, "An own Solana connection", "Enter an own key or address");
      await person.choose("1");
      await page(person, "An own Solana connection, the key", "Paste a Helius key");
      await person.enter();
      await person.see("Enter an own key or address");
      await person.choose("b");
      await person.see("These are needed rarely");
      await person.choose("3");
      await page(person, "Another wallet in the place of this one", "takes the place of the one that is here now");
      await person.choose("b");
      await person.see("These are needed rarely");
      await person.choose("b");
      await person.see("Your bot in AgenC Market", 60_000);
      await person.choose("q");
      await person.closed;
      expect(person.prose).toContain("The AgenC screen is closed.");

      const again = computer.person(["--here"], { columns: 84, rows: 24 });
      await page(again, "Set up already", "AgenC is set up on this computer since");
      await again.choose("2");
      await page(again, "Put a strange wallet aside", "type the word: aside");
      await again.kill();

      other = next.person(["--here"], { columns: 84, rows: 24 });
      await other.see("Set up the wallet for your bot");
      await other.choose("2");
      await page(other, "Restore, no file yet", "There is no backup on this computer yet.");
      mkdirSync(join(next.home, "backups"), { recursive: true, mode: 0o700 });
      cpSync(join(computer.home, "backups", file), join(next.home, "backups", file));
      await other.choose("a");
      await page(other, "Restore, the file is there", "These backups are on this computer.");
      await other.choose("p");
      await page(other, "Restore, the file is somewhere else", "Where is the backup file?");
      await other.enter();
      await other.see("These backups are on this computer.");
      await other.choose("1");
      await page(other, "Restore, the recovery code", "The recovery code of this backup");
      expect(other.prose).toContain(UNSEEN);
      await other.enter(code);
      await other.see("Your passphrase, first time");
      await other.enter(PASS);
      await other.see("Your passphrase, second time");
      await other.enter(PASS);
      await page(other, "Restore, saved", "Saved. Your wallet is back.", { address: true });
    } finally {
      await Promise.all([person, other].map((one) => one?.exit === null ? one.kill() : undefined));
      await Promise.all([computer.stop(), next.stop()]);
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe.skipIf(worldMissing !== null)("every page of a bot at work, on a local chain", () => {
  it("fits, is not cut, and names no address before the passphrase", async () => {
    world = await startWorld();
    const { market } = world;
    const [home, buyer, other] = await Promise.all([
      world.enrolledHome({ sol: 0.5, usdc: 12, mainSol: 1, mainUsdc: 40 }),
      world.party("buyer", { sol: 2, usdc: 50 }),
      world.party("worker", { sol: 1, usdc: 5 }).then(worker),
    ]);
    const bot = await startBot(world, home, MODULES);
    const seat = new Seat(...SIZES[0]);
    ui = new Ui(seat.port, (): Status => app.status, world.now);
    const files = new Home(home.paths);
    const app: App = { ui, now: world.now, log: vi.fn(), talk: new Talk(async () => channelOf(bot.ask), 30_000), config: home.config, home: files, replace: null as never,
      status: { wallet: "saved", risk: null, canStop: true } };
    let pages = start(app).catch((error: unknown) => error);
    const homePage = async () => { await seat.see("Your bot in AgenC Market", 60_000); };
    /** Read to the last part, then mark it. */
    const markYes = async () => {
      const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
      for (let part = 2; part <= parts; part += 1) {
        await seat.choose(" ");
        await seat.see(`(${part}/${parts})`);
      }
      await seat.choose("y");
    };

    await homePage();
    await page(seat, "Home, nothing waits", "Nothing waits for you.");
    await seat.choose("2");
    await page(seat, "Limits, none yet", "Your bot may do nothing alone.");
    await seat.choose("1");
    await page(seat, "Limits, work", "Work for others");
    await seat.choose("5");
    await page(seat, "Limits, kinds of work", "A number switches a kind on or off.");
    await seat.choose("b");
    await seat.see("Work for others");
    await seat.choose("1");
    await page(seat, "Limits, one figure", "How many jobs?");
    await seat.enter("many");
    await page(seat, "Limits, a figure that is none", "Please type a number like the one in the example.");
    await seat.enter("5");
    await seat.see("Jobs: 5");
    await seat.choose("b");
    await seat.see("What your bot may do alone");
    await seat.choose("2");
    await seat.see("Change buying");
    await seat.choose("2");
    await page(seat, "Limits, buying", "Buying from others");
    await seat.choose("b");
    await page(seat, "Limits, not saved yet", "Not saved yet.");
    await seat.choose("a");
    await page(seat, "The passphrase under the limits", "Let your bot do this alone");
    await seat.enter(TEST_PASSPHRASE);
    await page(seat, "Limits, on", "Saved. The S key stops everything at any time.");
    // The bar above says so at once.
    expect(seat.text).toMatch(/At risk now 0\.00 USDC of \d/);
    await seat.choose("b");
    await homePage();
    await seat.choose("s");
    await page(seat, "The S key", "Everything is off");
    await seat.choose(" ");

    await homePage();
    await seat.choose("3");
    await page(seat, "Money", "What the bot's wallet holds");
    await seat.choose("1");
    await page(seat, "Send money to your bot, which", "Your bot needs USDC");
    await seat.choose("1");
    await page(seat, "Send money to your bot, how much", "How much USDC?");
    await seat.enter("4000");
    await page(seat, "Too little money", /(not enough|too little|does not have|holds).* How much USDC\?/i);
    await seat.enter("5");
    await page(seat, "Send money to your bot, the figures", "Yes, go on to the passphrase");
    await seat.choose("y");
    await page(seat, "Send money to your bot, the passphrase", "Type your passphrase to send this once.");
    await seat.enter(TEST_PASSPHRASE);
    await page(seat, "Money was sent", "5.00 USDC went to the bot's wallet.");
    await seat.choose(" ");
    await seat.see("What the bot's wallet holds", 60_000);
    await seat.choose("3");
    await seat.see("Your bot needs USDC");
    await seat.choose("1");
    await page(seat, "Send money out, to whom", "The Solana address the money goes to.");
    await seat.enter(other.main);
    await seat.see("How much USDC?");
    await seat.enter("1");
    await page(seat, "Send money out, the figures", "Yes, go on to the passphrase", { address: true });
    await seat.choose("n");
    await seat.see("What the bot's wallet holds", 60_000);
    await seat.choose("b");
    await homePage();

    // ---- three requests at once: a job to post, a service to hire, one to offer
    const long = Array.from({ length: 24 }, (_, index) => `${index + 1}. A name with one sentence that says why it fits a small bakery in the old town.`).join("\n");
    const post = await bot.tool("market_buy", { action: "post", title: "Twenty-four names for a bakery", request: `Find names for a bakery.\n${long}`, deliver: "A list as text.", reward_usdc: "6.00", deliver_hours: 48 });
    const listing = await market.addService({ name: "Haiku writer", category: "writing", summary: "A haiku about your topic.", priceLamports: 10_000_000n, replyPrefix: "Quiet keys" });
    await eventually(async () => (await bot.tool("market_find", { query: "haiku" })).ok, "the service", 30_000).catch(() => undefined);
    const hire = await bot.tool("market_buy", { action: "hire", service: listing, request: "A haiku about a pier in winter." });
    const offer = await bot.tool("market_sell", { action: "offer", name: "Names for shops", summary: "Ten names for your shop, each with one sentence.", price_usdc: "3.00", needs: ["What the shop sells"], gives: ["Ten names as text"] });
    const three = (await bot.ask("asks.list")).asks.filter((ask) => ask.state === "open");
    await page(seat, `Home, ${three.length} things wait`, `${three.length} things wait for you.`);
    await seat.choose("1");
    const titles: Record<string, string> = { post: "A quote to post a job, longer than the window", hire: "A quote to hire a service", offer: "A quote to offer a service", register: "Register the bot for paid work" };
    for (const [index, ask] of three.entries()) {
      await seat.see(`${index + 1} of ${three.length}: `, 60_000);
      await page(seat, titles[ask.kind] ?? `A request: ${ask.kind}`, /Mark yes|There are no exact figures/, { address: true });
      if (!seat.text.includes("Mark yes")) {
        await seat.choose("l");
        continue;
      }
      await markYes();
    }
    await page(seat, "The passphrase under all yeses", "Type your passphrase to say yes", { once: true });
    // Somebody turns the phone. What was longer than a page is read again before the passphrase counts.
    seat.resize(...SIZES[1]);
    await page(seat, "Read again after the window changed its size", "The window changed its size.", { address: true });
    seat.resize(...SIZES[1]);
    for (let guard = 0; guard < 4 && !seat.text.includes("Passphrase:"); guard += 1) {
      await seat.see(/Mark yes|Passphrase:/, 60_000);
      if (seat.text.includes("Mark yes")) await markYes();
      await wait(800);
    }
    await page(seat, "The passphrase under all yeses, upright", "Type your passphrase to say yes", { once: true });
    await seat.enter(TEST_PASSPHRASE);
    await page(seat, "What became of the yeses", "Done", { address: true });
    await seat.choose(" ");
    // One can have changed with the yes before it: then it is looked at again.
    for (let guard = 0; guard < 12 && !seat.text.includes("Your bot in AgenC Market"); guard += 1) {
      await wait(1_500);
      if (seat.text.includes("Mark yes")) await markYes();
      else if (seat.text.includes("Passphrase:")) await seat.enter(TEST_PASSPHRASE);
      else if (seat.text.includes("Press any key.")) await seat.choose(" ");
    }
    await homePage();
    expect([post, hire, offer].map(({ ok }) => ok)).toEqual([true, true, true]);

    // ---- a delivery: pay for it, or not
    const task = await eventually(async () => (await bot.ctx.wallet.call("jobs.list", { agentId: bot.ctx.agentId })).jobs.find((job) => job.status === "waiting" && job.title.includes("names for a bakery"))?.task, "the posted job", 60_000);
    await take(other, task);
    await hand(other, task, "Crust and Crumb.\nThe Early Oven.");
    await eventually(async () => (await bot.tool("market_buy", { action: "read", order: post.data.order })).data?.state === "delivered", "the delivery", 60_000);
    await eventually(async () => (await bot.ask("asks.list")).asks.some((ask) => ask.kind === "pay" && ask.state === "open"), "the request to pay", 30_000);
    await seat.see(/\d thing/, 60_000);
    await seat.choose("1");
    await seat.see("Pay for", 60_000);
    await page(seat, "A quote to pay for a delivery", "Mark yes", { address: true });
    await seat.choose("n");
    await page(seat, "No to a payment", "You said no");
    if (seat.text.includes("Decide later")) await seat.choose(/(\d) {2}Decide later/.exec(seat.text)![1]!);
    else await seat.choose(" ");
    await homePage();
    await page(seat, "Home after a no to a payment", /things? waits? for you\.|Nothing waits for you\./);
    await bot.tool("market_buy", { action: "turn_down", order: post.data.order, reason: "The job asks for twenty-four names. These are two." });
    await eventually(async () => (await bot.ask("asks.list")).asks.some((ask) => ask.kind === "turn_down" && ask.state === "open"), "the request to turn it down", 30_000);
    await seat.see(/\d things? waits? for you\./, 60_000);
    await seat.choose("1");
    await seat.see("Turn down", 60_000);
    await page(seat, "A quote to turn a delivery down", "Mark yes", { address: true });
    // The person changes their mind in the chat while the page stands there.
    await bot.tool("market_buy", { action: "changes", order: post.data.order, reason: "Two names are here. Please add the other twenty-two." });
    await seat.see("The question has changed.", 60_000);
    await page(seat, "The question changed while it was read", "The question has changed.", { address: true });
    await seat.choose("l");
    for (let guard = 0; guard < 4 && !seat.text.includes("Your bot in AgenC Market"); guard += 1) {
      await wait(800);
      if (seat.text.includes("Decide later")) await seat.choose(/(\d) {2}Decide later/.exec(seat.text)![1]!);
      else if (seat.text.includes("Press any key.")) await seat.choose(" ");
    }
    await homePage();

    // ---- time over: of a request, and of the limits
    bot.ctx.asks.open({ kind: "top_up", subject: "SOL", title: "0.05 SOL more for the bot's wallet", reason: "", by: "chat-1", data: { asset: "SOL", units: "50000000" }, until: world.now() + 4 * 60_000 });
    await seat.choose("1");
    for (let guard = 0; guard < 6 && !seat.text.includes("Send 0.05 SOL to your bot"); guard += 1) {
      await seat.see(/Mark yes|Send 0\.05 SOL/, 60_000);
      if (!seat.text.includes("Send 0.05 SOL to your bot")) await seat.choose("l");
      await wait(500);
    }
    await seat.see("Send 0.05 SOL to your bot", 60_000);
    await world.sleep(6 * 60_000);
    await page(seat, "The time of a request is over", "This is over");
    await seat.choose(" ");
    for (let guard = 0; guard < 4 && !seat.text.includes("Your bot in AgenC Market"); guard += 1) {
      await wait(800);
      if (seat.text.includes("Decide later")) await seat.choose(/(\d) {2}Decide later/.exec(seat.text)![1]!);
      else if (seat.text.includes("Press any key.")) await seat.choose(" ");
    }
    await homePage();
    await bot.ask("limits.set", { secret: home.secret, limits: { ...sampleLimits(world.now()), until: world.now() + 3_600_000 } satisfies LimitsInput });
    await world.sleep(2 * 3_600_000);
    // Nobody pressed a key for two hours, so the pages ended. The owner comes back.
    expect(await pages).toMatchObject({ reason: "idle" });
    pages = start(app).catch((error: unknown) => error);
    await homePage();
    await seat.choose("2");
    await page(seat, "Limits, their time is over", "Your limits have ended.");
    await seat.choose("b");
    await homePage();

    // ---- the end of the bot's work, and a wallet that came back
    await seat.choose("5");
    await seat.see("These are needed rarely");
    await seat.choose("4");
    await page(seat, "Stop working for good", /Not now: |never took a job here|Comes back/);
    seat.hangUp();
    await pages;
    void buyer;

    await bot.stop();
    markRestored(home, world.now());
    const back = await startBot(world, home, MODULES);
    const last = new Seat(...SIZES[0]);
    ui = new Ui(last.port, (): Status => app.status, world.now);
    const more = start({ ...app, ui, talk: new Talk(async () => channelOf(back.ask), 30_000) }, true).catch((error: unknown) => error);
    await page(last, "After a restore: is the old computer gone", "The old computer must be gone.");
    await last.choose("b");
    await page(last, "Home of a wallet that came from a backup", "Your bot takes no job here until you say that the old computer is gone.");
    await last.choose("g");
    await last.see("It is gone, my passphrase comes next", 60_000);
    const parts = Number(/\(1\/(\d+)\)/.exec(last.text)?.[1] ?? 1);
    for (let part = 2; part <= parts; part += 1) {
      await last.choose(" ");
      await last.see(`(${part}/${parts})`);
    }
    await last.choose("y");
    await page(last, "After a restore, the passphrase", "Type your passphrase to let your bot work here.");
    await last.enter(TEST_PASSPHRASE);
    await page(last, "After a restore, the bot may work again", "Your bot may work here now");
    last.hangUp();
    await more;
  });
});
