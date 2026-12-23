import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { prepareWorkReview } from "./workerReview.js";

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const controller = new AbortController();
  const expiresAt = Date.now() + 30000;
  const agentId = "worker";
  const task = "B".repeat(43);
  const scope = { action: "claim" as const, task };
  const grant = { network: "sandbox" as const, agentId, expiresAt, scope, access: "work" as const, capabilities: [] };
  const quote = { id: "once", agentId, expiresAt, action: "claim", job: { task, buyer: "buyer" },
    charge: { lamports: "123", usdCents: 1 } };
  const status = { network: "sandbox", main: { address: "owner" }, offline: false,
    agents: [{ id: agentId, address: "seller", balanceKnown: true, earn: { enabled: true, chooseOpenJobs: true } }] };
  const decision = vi.fn(async (params: { id: string; approve: boolean }) => ({ approved: params.approve }));
  const call = vi.fn(async (method: string, params: { id: string; approve: boolean }) => {
    if (method === "overview") return status;
    if (method === "work.pending") return [structuredClone(quote)];
    if (method === "work.decide") return decision(params);
    throw new Error("unexpected method");
  });
  const owner = { role: "owner", agentId: null, call, close: vi.fn() } as unknown as WalletClient;
  const begin = () => prepareWorkReview(owner, grant, publicKey, controller.signal);
  return { owner, begin, grant, publicKey, controller, decision, status, quote,
    signed: (s: string) => sign(null, Buffer.from(s), privateKey) };
}

it("forwards one exact owner approval, never a repeated decision", async () => {
  const { begin, signed, decision, quote } = fixture();
  const { statement, complete } = await begin();
  expect(JSON.parse(statement).quote).toEqual(quote);
  const receipt = signed(statement);
  const results = await Promise.allSettled([complete(receipt), complete(receipt)]);
  expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(decision).toHaveBeenCalledTimes(1);
});

it("a signed decline consumes the same challenge and cannot be reinterpreted as approval", async () => {
  const { begin, signed, decision } = fixture();
  const q = await begin();
  expect(JSON.parse(q.declineStatement).purpose).toBe("agenc.worker.decline.v1");
  await expect(q.decline(signed(q.declineStatement))).resolves.toEqual({ approved: false });
  await expect(q.complete(signed(q.statement))).rejects.toThrow();
  expect(decision).toHaveBeenCalledWith({ id: "once", approve: false });
  for (const swap of [true, false]) {
    const other = await begin();
    await expect(swap ? other.complete(signed(other.declineStatement)) : other.decline(signed(other.statement))).rejects.toThrow();
  }
  expect(decision).toHaveBeenCalledTimes(1);
});

it("refuses a changed charge, recipient, network, job, quote or an expired or withdrawn decision", async () => {
  const changes: ((ctx: ReturnType<typeof fixture>) => void)[] = [
    c => c.quote.charge.lamports = "124", c => c.quote.job.buyer = "different",
    c => c.status.network = "mainnet", c => c.quote.job.task = "D".repeat(43),
    c => c.quote.id = "replacement", c => c.quote.expiresAt = Date.now() - 1,
    c => c.status.main.address = "different", c => c.status.agents[0]!.address = "different",
    c => c.status.agents[0]!.balanceKnown = false, c => c.status.offline = true,
    c => c.controller.abort(), c => c.status.agents[0]!.earn.enabled = false,
  ];
  for (const change of changes) {
    const ctx = fixture();
    const { statement, complete } = await ctx.begin();
    change(ctx);
    await expect(complete(ctx.signed(statement))).rejects.toThrow();
    expect(ctx.decision).not.toHaveBeenCalled();
  }
});

it("never shows a decision that waits for another job of the same agent", async () => {
  const { begin, quote } = fixture();
  quote.job.task = "D".repeat(43);
  await expect(begin()).rejects.toThrow();
});

it("refuses an unrelated signer, modified text and a receipt for another challenge", async () => {
  const { begin, signed, decision } = fixture();
  const other = fixture();
  const prior = await begin();
  for (const invalid of [other.signed, (s: string) => signed(s + " "), () => signed(prior.statement)]) {
    const r = await begin();
    await expect(r.complete(invalid(r.statement))).rejects.toThrow();
    expect(decision).not.toHaveBeenCalled();
  }
});

it("refuses changed delivery bytes before fetching an owner decision", async () => {
  const { grant, publicKey, owner, controller, decision } = fixture();
  const scope = { task: grant.scope.task, action: "submit" as const, claimId: "claim",
    textHash: createHash("sha256").update("approved").digest("hex") };
  await expect(prepareWorkReview(owner, { ...grant, scope }, publicKey, controller.signal, "different")).rejects.toThrow();
  expect(decision).not.toHaveBeenCalled();
});
