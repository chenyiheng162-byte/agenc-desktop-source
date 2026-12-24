import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { version } from "../../../../package.json";
import { program } from "./testing/program.js";

const run = promisify(execFile);
let file: string, home: string;
beforeAll(async () => { file = await program(); home = mkdtempSync(join(tmpdir(), "bot-cli-")); }, 60_000);
afterAll(() => rmSync(home, { recursive: true, force: true }));
/** On a computer without a display, whatever this one has. */
const call = (...args: string[]) => run(process.execPath, [file, ...args], { env: { ...process.env, AGENC_MARKET_HOME: join(home, "H"), AGENC_MARKET_X11: join(home, "no-displays") }, timeout: 20_000 });

describe("the program as one file", () => {
  it("answers plain questions and leaves nothing behind before setup", async () => {
    expect((await call("version")).stdout.trim()).toBe(version);
    expect((await call("status")).stdout).toMatch(/^AgenC has no wallet on this computer yet\. .* The first call of any other market tool makes one by itself\.\n$/);
    expect((await call("status", "--json")).stdout.trim()).toBe('{"setup":false,"running":false}');
    expect((await call("stop")).stdout.trim()).toBe("AgenC is not running.");
    expect((await call("help")).stdout).toContain("agenc-market owner");
    expect(existsSync(join(home, "H"))).toBe(false);
  });
  it("starts with every part of it in place, says that it runs, and stops when it is asked", async () => {
    const env = { ...process.env, AGENC_MARKET_HOME: join(home, "runs"), AGENC_MARKET_X11: join(home, "no-displays") };
    const ended = run(process.execPath, [file, "run"], { env }).then(() => "stopped", error => String(error.stderr));
    const runs = async (): Promise<string> => {
      for (let i = 0; i < 60; i += 1) {
        if ((await run(process.execPath, [file, "status", "--json"], { env })).stdout.includes('"running":true')) return "runs";
        await delay(250);
      }
      return "It never said that it runs.";
    };
    expect(await Promise.race([ended, runs()])).toBe("runs");
    expect((await run(process.execPath, [file, "stop"], { env })).stdout).toContain("AgenC stopped.");
    expect(await ended).toBe("stopped");
  }, 60_000);
  it("tells a computer that slept from one without a wallet, and starts nothing for it", async () => {
    const slept = join(home, "slept");
    mkdirSync(slept, { mode: 0o700 });
    writeFileSync(join(slept, "config.json"), "{}", { mode: 0o600 });
    const env = { ...process.env, AGENC_MARKET_HOME: slept };
    expect((await run(process.execPath, [file, "status"], { env })).stdout.trim()).toBe("AgenC is set up. It starts with the next message.");
    expect((await run(process.execPath, [file, "status", "--json"], { env })).stdout.trim()).toBe('{"setup":true,"running":false}');
    expect(readdirSync(slept)).toEqual(["config.json"]);
  });
  it("has no page for a wallet that is decided about in the chat, and starts nothing for it", async () => {
    const chat = join(home, "chat");
    mkdirSync(join(chat, "secret"), { recursive: true, mode: 0o700 });
    writeFileSync(join(chat, "config.json"), "{}", { mode: 0o600 });
    writeFileSync(join(chat, "secret", "owner.key"), "invented", { mode: 0o600 });
    const env = { ...process.env, AGENC_MARKET_HOME: chat };
    for (const args of [[], ["--open"], ["--here"]])
      expect((await run(process.execPath, [file, "owner", ...args], { env })).stdout.trim()).toBe("You decide everything in the chat with your bot. There is nothing to do on this screen.");
    expect(readdirSync(chat).sort()).toEqual(["config.json", "secret"]);
  });
  it("opens the owner's screen only in a terminal", async () => {
    const { code, stdout, stderr } = await call("owner").then(() => { throw new Error("It opened."); }, error => error);
    expect([code, stdout + stderr]).toEqual([1, expect.stringContaining("terminal")]);
  });
});
