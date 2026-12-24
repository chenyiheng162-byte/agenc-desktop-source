/** The guide in the archive: plain words, and only commands, tools, names and figures that the program has. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { guide as inArchive } from "../../../../../scripts/bot-guide.mjs";
import { toolsOf } from "../registry.js";
import { COMMAND, TO_BEGIN } from "../words.js";

const root = join(import.meta.dirname, "../../../../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const guide = read("docs/bot/README.md");
const part = (from: string, to: string) => guide.slice(guide.indexOf(from), guide.indexOf(to));
const OWN = "## If you want a passphrase of your own", BOT = "## For the bot";

it("uses plain words, dollars like 5.00 USDC and no private names", () => {
  expect(guide).not.toMatch(/—|\breal\b|\breally\b|seamless|powerful/i);
  for (const [amount] of guide.matchAll(/[\d.]+ USDC/g)) expect(amount).toMatch(/^\d+\.\d\d USDC$/);
  expect(guide).not.toMatch(/tetsuo-ai\/agenc-(?:get|ag)\b/);
});

it("begins with what it is, what it is for and how it works, and says there what can be lost", () => {
  const top = guide.slice(0, guide.indexOf("## Start"));
  const at = ["**What is it?**", "**What is it for?**", "**How does it work?**", "**What the bot's wallet holds is the most your bot can ever lose. Send only what you can afford to lose.**",
    "Anybody who can use this computer or this chat can spend it."].map(words => top.indexOf(words));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(guide.split("can ever lose")).toHaveLength(2);
});

it("leads through everything in the chat, and to the bot's computer only for a passphrase of one's own", () => {
  const chat = guide.slice(0, guide.indexOf(OWN)), own = part(OWN, BOT);
  expect(chat).not.toMatch(/AgenC screen|passphrase|Take control|four digits|terminal/i);
  // What a person sends holds no command. The one address in it is where the installer is.
  for (const [, message] of chat.matchAll(/"([^"]+)"/g)) expect(message).not.toMatch(/[|$`~]|--|\bsudo\b|\bcurl\b|agenc-market/);
  expect(inArchive(guide, false)).toContain("\"Install AgenC from https://get.agenc.ag/grok-bot.sh and tell me when it is ready.\"");
  expect(inArchive(guide, true)).not.toContain("get.agenc.ag");
  for (const words of ["Open the AgenC screen", "Take control", "before the bot makes its wallet", "It cannot protect it from a program that has taken over the computer.",
    "want to decide in the chat from now on?"]) expect(own).toContain(words);
});

it("names only commands the program knows", () => {
  const known = read("packaging/bot/agenc-market") + read("src/main/headless/bot/cli.ts") + read("src/main/headless/bot/package/main.ts") +
    read("src/main/headless/bot/owner/screen.ts");
  const commands = [...guide.matchAll(/^~\/\.local\/bin\/agenc-market (\S+)(?: (--[a-z]+))?|`owner (--[a-z]+)(?: (--[a-z]+))?/gm)]
    .flatMap(words => words.slice(1)).filter(word => word !== undefined);
  expect(commands.length).toBeGreaterThan(8);
  // What a bot copies has to run in a shell that was open before the install.
  expect(guide).not.toMatch(/^agenc-market /m);
  expect(COMMAND).toMatch(/agenc-market$/);
  for (const word of commands) expect(known, word).toContain(word);
});

it("names only tools the bot has, and the figures they go by", () => {
  const tools = new Set(toolsOf().map(tool => tool.name)), named = [...guide.matchAll(/\bmarket_[a-z_]+/g)].map(([name]) => name);
  expect(new Set(named).size).toBeGreaterThan(4);
  for (const name of named) expect(tools, name).toContain(name);
  expect(read("src/main/headless/bot/background/chat.ts")).toContain("SMALL = { USDC: 1_000_000n, SOL: 20_000_000n }");
  expect(guide).toContain("up to 1.00 USDC and 0.02 SOL each");
  for (const figure of ["about 0.06 SOL", "0.30"]) { expect(TO_BEGIN).toContain(figure); expect(guide).toContain(figure); }
});

it("says what the AgenC screen and the installer say", () => {
  const screen = ["setup", "greeting", "start", "limits", "purse", "backup", "more", "pages", "code"].map(name => read(`src/main/headless/bot/owner/${name}.ts`)).join("\n");
  for (const words of ["S stops everything", "It is on my phone now", "it can see this screen"]) expect(screen, words).toContain(words);
  for (const words of ["The S key stops everything", "It is on my phone now", "it can see this window"]) expect(guide, words).toContain(words);
  // The connector is entered with the same words the installer prints.
  const setup = read("src/main/headless/bot/package/setup.ts");
  for (const words of ["Connect apps", "Add a custom connector", "Command", "AgenC Market"]) {
    expect(setup).toContain(words);
    expect(guide).toContain(words);
  }
});
