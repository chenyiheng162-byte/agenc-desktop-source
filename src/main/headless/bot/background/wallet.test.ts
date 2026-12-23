import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { botPaths, prepareFolders } from "../paths.js";
import { openService } from "./wallet.js";

const KEY = "invented-key-4711-0815";
const CONNECTIONS = [`https://solana.example?api-key=${KEY}`, `https://solana.example/v2/${KEY}`];

/** A stand-in for the wallet service. It names its connection as a URL spells it, or a part of it, and never opens. */
async function started(rpcUrl: string, body: string) {
  const paths = botPaths(mkdtempSync(join(tmpdir(), "bot-link-")));
  prepareFolders(paths);
  const program = join(paths.home, "service.mjs");
  writeFileSync(program, `
    import { createServer } from "node:net";
    import { createInterface } from "node:readline";
    const [line] = await new Promise(resolve => createInterface({ input: process.stdin }).once("line", (...all) => resolve(all)));
    const url = new URL(JSON.parse(line).rpcUrl), socket = process.argv[process.argv.indexOf("--socket") + 1];
    const say = text => process.stderr.write(text + "\\n");
    ${body}`);
  const log: string[] = [];
  const open = openService({ argv: [process.execPath, program], line: { rpcUrl }, readyMs: 20_000 });
  const failure = await open({ paths, network: "mainnet", unlockSecret: "", onEvent: () => {}, log: line => void log.push(line) })
    .then(() => null, (error: Error) => error.message);
  return { failure, log };
}

describe("what the wallet service says about the owner's own connection", () => {
  it.each(CONNECTIONS)("names no key when it does not start: %s", async (connection) => {
    const { failure } = await started(connection, `say(url.href + " did not take ${KEY}."); process.exit(1);`);
    expect(failure).toBe("[solana connection] did not take [solana connection].");
  });
  it.each(CONNECTIONS)("names no key in the log: %s", async (connection) => {
    const { log } = await started(connection, `
      createServer(client => { say(url.href + " did not take ${KEY}."); setTimeout(() => client.destroy(), 300); })
        .listen(socket, () => process.stdout.write(JSON.stringify({ socket, mainAddress: "" }) + "\\n"));`);
    expect(log).toContain("wallet: [solana connection] did not take [solana connection].");
  });
});
