// The wallet service's side of the local test chain: the same Chain, MarketServices and PriceSource the service gets
// from its own connection, answered by market-process.mjs. Signing, the send wrappers and their scopes stay in the
// wallet's process, as in production. Tests only.
import { createMarketplaceClient } from "@tetsuo-ai/marketplace-sdk";
import { sendThroughTransport } from "agenc-wallet/chain.js";
import { WalletError } from "agenc-wallet/errors.js";
import { operationTransport } from "agenc-wallet/operation-transport.js";
import { RpcBusyError } from "agenc-wallet/rpc-limit.js";
import { scopedSendTransport, transportSignal } from "agenc-wallet/transport-scope.js";
import { connectRemote } from "./remote.mjs";

const classes = {
  WalletError: (message, { code, retryable }, cause) => new WalletError(code, message, { cause, ...(retryable !== undefined && { retryable }) }),
  RpcBusyError: (_message, { retryAt }) => new RpcBusyError(retryAt),
};
// Built here from the transport, because they carry a signer or a scope.
const LOCAL = new Set(["clientFor", "sendSigned"]);

export async function remoteMarket(socketPath, who, shape) {
  const remote = await connectRemote(socketPath, who, classes);
  let pausedUntil = 0;
  const ask = async (target, method, args, flags) => {
    try { return await remote.call(target, method, args, flags); }
    catch (error) {
      if (error instanceof RpcBusyError) pausedUntil = error.retryAt;
      throw error;
    }
  };
  const transport = {
    getLatestBlockhash: () => ask("transport", "getLatestBlockhash", []),
    resolveAddressLookupTables: keys => ask("transport", "resolveAddressLookupTables", [keys]),
    getRewardLookupAccounts: (table, protocol) => ask("transport", "getRewardLookupAccounts", [table, protocol]),
    simulateTransaction: tx => ask("transport", "simulateTransaction", [tx]),
    async sendAndConfirm(tx, beforeSend) {
      beforeSend?.();
      return ask("send", "send", [tx], { scoped: transportSignal() !== undefined });
    },
  };
  const sending = operationTransport(scopedSendTransport(transport));
  const chain = {
    network: "sandbox",
    transferFeeLamports: BigInt(shape.fee),
    get rpcPaused() { return pausedUntil > Date.now(); },
    gpa: { getProgramAccounts: params => ask("gpa", "getProgramAccounts", [params]) },
    clientFor: signer => createMarketplaceClient({ transport: sending, signer }),
    sendSigned: tx => sendThroughTransport(sending, tx, transport),
  };
  for (const name of shape.chain) if (!LOCAL.has(name) && !(name in chain)) chain[name] = (...args) => ask("chain", name, args);

  const services = {
    fileLinkPrefix: shape.fileLinkPrefix,
    resultUploader: () => ({ url: "https://sandbox.invalid/results", async fetch(_input, init) {
      const { status, body } = await ask("services", "upload", [init?.body]);
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    } }),
    async fetchResult({ onMiss, ...input }) {
      const { value, misses } = await ask("services", "fetchResult", [input]);
      for (const why of misses) onMiss?.(...why);
      return value;
    },
    async fetchFile(hash, onMiss) {
      const { value, misses } = await ask("services", "fetchFile", [hash]);
      for (const why of misses) onMiss?.(...why);
      return value;
    },
    taskThreadTransport: { baseUrl: "https://sandbox.invalid", get: route => ask("thread", "get", [route]), post: (...args) => ask("thread", "post", args) },
  };
  for (const name of shape.services) if (!(name in services)) services[name] = (...args) => ask("services", name, args);
  // The site that keeps what a buyer writes about a posted job.
  const reviewRelay = async (url, { body }) => new Response(JSON.stringify(await ask("site", "review", [String(url), String(body)])));
  return { chain, services, reviewRelay, prices: { solUsd: () => ask("prices", "solUsd", []) }, close: () => remote.close() };
}
