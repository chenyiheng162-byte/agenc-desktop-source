// The genuine wallet service with the local test chain behind it. The same command line, start-up line and ready line
// as `agenc-wallet serve`. Unlike practice money there it keeps its records over a restart, because its chain does.
// `restore --file <backup>` puts a backup into an empty folder, as `agenc-wallet restore` does.
// Tests only.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { withAgentExecutors } from "agenc-wallet/agent-executors.js";
import { restoreBackup } from "agenc-wallet/backup.js";
import { earnOptions } from "agenc-wallet/earn-bootstrap.js";
import { describeError, WalletError } from "agenc-wallet/errors.js";
import { logSafe } from "agenc-wallet/log.js";
import { PollPolicy } from "agenc-wallet/poll-policy.js";
import { serveWallet } from "agenc-wallet/server.js";
import { SharedReads } from "agenc-wallet/shared-reads.js";
import { parseBootstrap } from "agenc-wallet/standalone.js";
import { AgencWallet } from "agenc-wallet/wallet.js";
import { ownerGuarded } from "agenc-wallet/owner-guard.js";
import { remoteMarket } from "./remote-chain.mjs";

const log = line => process.stderr.write(new Date().toISOString() + " " + logSafe(line) + "\n");
const number = name => process.env[name] ? Number(process.env[name]) : undefined;

function firstLine() {
  return new Promise(resolve => {
    let seen = "";
    const read = part => {
      seen += part;
      const at = seen.indexOf("\n");
      if (at < 0) return;
      process.stdin.off("data", read);
      resolve(seen.slice(0, at));
    };
    process.stdin.on("data", read);
    process.stdin.once("end", () => resolve(seen));
  });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    "data-dir": { type: "string" }, socket: { type: "string" }, network: { type: "string" }, file: { type: "string" },
  } });
  if (positionals[0] !== "serve" && positionals[0] !== "restore") throw new WalletError("BAD_REQUEST", "Only serve and restore are available here.");
  const network = values.network ?? "sandbox";
  const dataDir = path.join(path.resolve(values["data-dir"]), network === "sandbox" ? "practice" : network);
  if (positionals[0] === "restore") {
    const { unlockSecret, password } = JSON.parse(await firstLine());
    await restoreBackup({ dataDir, unlockSecret: Buffer.from(unlockSecret, "base64"), text: readFileSync(values.file, "utf8"), password, network, now: Date.now() });
    process.exit(0);
  }
  const socketPath = path.resolve(values.socket);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const bootstrap = parseBootstrap(await firstLine());
  const gone = new Promise(resolve => { process.stdin.once("end", resolve); process.stdin.once("close", resolve); process.stdin.resume(); });
  const market = await remoteMarket(process.env.AGENC_TEST_MARKET, process.env.AGENC_TEST_PARTY ?? "wallet", JSON.parse(process.env.AGENC_TEST_SHAPE));
  const pollIntervalMs = number("AGENC_TEST_POLL_MS");
  // Half of it would refuse what the stand-in still has to do: all of it from the service, or nothing.
  const ownerGuard = process.env.AGENC_TEST_GUARD === "1" && ownerGuarded(bootstrap);
  const wallet = await AgencWallet.openConfigured({ dataDir, unlockSecret: Buffer.from(bootstrap.unlockSecret, "base64"), create: true, ownerGuard }, () => ({
    chain: market.chain, services: market.services, prices: market.prices, reviewRelay: market.reviewRelay,
    polls: new PollPolicy(), shared: new SharedReads({ enabled: false }),
    earn: { ...withAgentExecutors(earnOptions(bootstrap), bootstrap.earn?.agentExecutors,
      executor => earnOptions({ ...bootstrap, earn: { executor } }).executor), ...(pollIntervalMs && { pollIntervalMs, maxIdlePollIntervalMs: pollIntervalMs }) },
    log, privateSocketDir: path.dirname(socketPath),
    ...(number("AGENC_TEST_STEP_MS") && { chosenStepCheckMs: number("AGENC_TEST_STEP_MS") }),
  }));
  let server;
  let stopHeartbeats = () => {};
  try {
    server = await serveWallet({ wallet, socketPath, grantFile: path.join(dataDir, "connection-grants.json"), network, background: false,
      ownerToken: bootstrap.ownerToken, agentExists: id => wallet.hasAgent(id), log });
    wallet.start(number("AGENC_TEST_TICK_MS"));
    stopHeartbeats = wallet.startListingHeartbeats();
  } catch (error) { await wallet.close(); throw error; }
  process.stdout.write(JSON.stringify({ ready: true, socket: server.socketPath, network, mainAddress: wallet.mainAddress }) + "\n");
  let stopping = false;
  const stop = async reason => {
    if (stopping) return;
    stopping = true;
    log("stopping (" + reason + ")");
    stopHeartbeats();
    await server.close();
    await wallet.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void stop("SIGINT"));
  process.once("SIGTERM", () => void stop("SIGTERM"));
  await gone;
  await stop("the host went away");
}

main().catch(error => {
  process.stdin.destroy();
  process.stderr.write((error instanceof WalletError ? error.message : describeError(error)) + "\n");
  process.exit(1);
});
