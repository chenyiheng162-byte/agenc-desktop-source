import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { prepareHireReview } from "./ownerReview.js";

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const controller = new AbortController();
  const binding = { network: "sandbox" as const, main: "main", agentId: "buyer1", buyer: "payer",
    provider: "worker", listing: "service", approvalId: "approval", jobId: "job" };
  const overview = {
    network: "sandbox", main: { address: "main", balanceKnown: true }, offline: false,
    capabilities: ["job-terms", "job-spend-quotes"],
    agents: [{ id: "buyer1", address: "payer", balanceKnown: true }],
  };
  const money = (lamports: string) => ({ lamports, usdCents: null });
  const price = money("90000");
  const terms = { deadline: Math.floor(Date.now()/1000)+3600, reviewWindowSecs: 86400,
    hire: { listingVersion: "1", price } };
  const shared = { kind: "hire", agentId: "buyer1", request: "Suggest a title.", acceptance: ["One line"], terms, price };
  const approval = structuredClone({ ...shared, id: "approval", jobId: "job", expiresAt: Date.now()+60000,
    service: { provider: "worker", listing: "service", listingVersion: "1", details: "ready", price },
    networkFees: money("2000"), total: money("99000"), refundableDeposit: money("7000"), fromMain: money("99000") });
  const job = structuredClone({ ...shared, id: "job", role: "buying", listing: "service", provider: "worker", status: "needs_approval" });
  const outcome = { status: "pending", job, approval };
  const decide = vi.fn(async (_params: object) => ({ job }));
  const call = vi.fn(async (method: string, params: object) => {
    if (method === "overview") return structuredClone(overview);
    if (method === "approvals.outcome") {
      expect(params).toEqual({ approvalId: "approval" });
      return structuredClone(outcome);
    }
    if (method === "approvals.decide") return decide(params);
    throw Error("Unexpected call");
  });
  const owner = { role: "owner", call } as unknown as WalletClient;
  const begin = () => prepareHireReview(owner, binding, publicKey, controller.signal);
  return { overview, decide, begin, outcome, binding, controller, call,
    signed: (s: string) => sign(null, Buffer.from(s), privateKey) };
}

it.each([true, false])("binds a direct hire to its specific owner decision (%s)", async approve => {
  const f = fixture();
  const review = await f.begin();
  const statement = approve ? review.statement : review.declineStatement;
  expect(JSON.parse(statement)).toMatchObject({ purpose: approve ? "agenc.hire.approve.v1" : "agenc.hire.decline.v1",
    provider: "worker", buyer: "payer", main: "main", quote: f.outcome.approval });
  const go = () => (approve ? review.complete : review.decline)(f.signed(statement));
  const results = await Promise.allSettled([go(), go()]);
  expect(results.map(x => x.status)).toEqual(["fulfilled", "rejected"]);
  expect(f.decide).toHaveBeenCalledOnce();
  expect(f.decide).toHaveBeenCalledWith({ approvalId: "approval", approve });
});

it("refuses a chat answer, unsigned close, wrong decision, signer or previous prompt", async () => {
  const f = fixture();
  const prior = await f.begin();
  for (const receipt of [Buffer.from("Approve"), Buffer.from("decline"), f.signed(prior.statement)]) {
    const r = await f.begin();
    await expect(r.complete(receipt)).rejects.toThrow();
  }
  const a = await f.begin(), b = await f.begin(), c = await f.begin();
  await expect(a.decline(f.signed(a.statement))).rejects.toThrow();
  await expect(b.complete(f.signed(b.declineStatement))).rejects.toThrow();
  await expect(c.complete(fixture().signed(c.statement))).rejects.toThrow();
  expect(f.decide).not.toHaveBeenCalled();
});

it("rechecks identities, expiry, brief, amounts, connectivity and quote state before dispatch", async () => {
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    f => f.overview.main.address = "other", f => f.overview.agents[0]!.address = "other",
    f => f.overview.network = "mainnet", f => f.overview.offline = true, f => f.controller.abort(),
    f => f.outcome.status = "approved", f => f.outcome.approval.id = "new",
    f => f.outcome.approval.service.provider = "other", f => f.outcome.job.provider = "other",
    f => f.outcome.approval.networkFees.lamports = "2900", f => f.outcome.approval.fromMain.lamports = "0",
    f => f.outcome.approval.request = "new", f => f.outcome.approval.total.lamports = "100000",
    f => f.outcome.job.acceptance.push("new"), f => f.outcome.approval.expiresAt = Date.now()-1,
  ];
  for (const change of changes) {
    const f = fixture();
    const review = await f.begin();
    change(f);
    await expect(review.complete(f.signed(review.statement))).rejects.toThrow();
    expect(f.decide).not.toHaveBeenCalled();
  }
});

it("refuses an answer that comes after the quote's time, also while the wallet still lists the quote", async () => {
  for (const approve of [true, false]) {
    const f = fixture();
    const review = await f.begin();
    const clock = vi.spyOn(Date, "now").mockReturnValue(f.outcome.approval.expiresAt);
    await expect(approve ? review.complete(f.signed(review.statement)) : review.decline(f.signed(review.declineStatement))).rejects.toThrow();
    clock.mockRestore();
    expect(f.decide).not.toHaveBeenCalled();
  }
});

it("rejects a different provider up front and never retries a lost reply", async () => {
  const f = fixture();
  f.binding.provider = "unrelated";
  await expect(f.begin()).rejects.toThrow();
  f.binding.provider = "worker";
  const review = await f.begin();
  f.decide.mockRejectedValueOnce(Error("Disconnected"));
  await expect(review.complete(f.signed(review.statement))).rejects.toThrow("Disconnected");
  await expect(review.decline(f.signed(review.declineStatement))).rejects.toThrow();
  expect(f.decide).toHaveBeenCalledOnce();
});
