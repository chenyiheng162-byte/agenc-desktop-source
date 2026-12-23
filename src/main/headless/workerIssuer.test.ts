import { expect, it, vi } from "vitest";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { issueWorkerScope } from "./workerIssuer.js";

const task = "A".repeat(43);
const agentId = "test-worker";
const scope = { action: "claim" as const, task };

function fixture() {
  const controller = new AbortController();
  const earn = { enabled: true, state: "watching", chooseOpenJobs: true, switchPending: false };
  const session = { network: "sandbox" as const, agentId, scope, signal: controller.signal, expiresAt: Date.now() + 60_000 };
  const status = {
    network: "sandbox", agents: [{ id: agentId, earn, balanceKnown: true }], offline: false,
    capabilities: ["scoped-work", "chosen-work", "own-delivery-v2"],
  };
  const page = { jobs: [{ task, criteria: ["Agreed outputs v1: text-only delivery allowed; no required files"] }], eligibility: undefined as {task: string; code: string} | undefined, held: null as { task: string; claimId: string; canSubmit: boolean } | null, roomFailure: "" };
  const pending: { agentId: string; job: { task: string } }[] = [];
  const call = vi.fn(async (method: string) => {
    if (method === "overview") return status;
    if (method === "work.list") return page;
    if (method === "work.pending") return pending;
    throw new Error("Unexpected method");
  });
  const owner = { role: "owner", agentId: null, call, close: vi.fn() } as unknown as WalletClient;
  return { session, status, page, pending, earn, owner, controller, call };
}

it("checks an authenticated seller, room and selected job without moving money or reading a token", async () => {
  const { session, owner, call, status } = fixture();
  expect(await issueWorkerScope(owner, session)).toEqual({ agentId, access: "work", scope,
    expiresAt: session.expiresAt, network: "sandbox", capabilities: status.capabilities });
  expect(call.mock.calls.map(row => row[0])).toEqual(["overview", "work.list", "work.pending"]);
});

it("requires the held claim for a submission and refuses a second pending decision", async () => {
  const { session, owner, page, pending } = fixture();
  const submit = { ...session, scope: { action: "submit" as const, task, textHash: "a".repeat(64) } };
  await expect(issueWorkerScope(owner, submit)).rejects.toThrow();
  page.held = { task, claimId: "chosen", canSubmit: false };
  page.eligibility = { task, code: "held" };
  expect((await issueWorkerScope(owner, submit)).scope).toEqual({ ...submit.scope, claimId: "chosen" });
  await expect(issueWorkerScope(owner, session)).rejects.toThrow();
  pending.push({ agentId, job: { task } });
  await expect(issueWorkerScope(owner, submit)).rejects.toThrow();
});

it("fails closed for an offline, disabled, mismatched or unavailable seller", async () => {
  const changes: ((ctx: ReturnType<typeof fixture>) => void)[] = [
    c => c.status.network = "mainnet", c => c.status.offline = true, c => c.status.agents[0]!.balanceKnown = false,
    c => c.status.capabilities.pop(), c => c.status.agents[0]!.id = "different",
    c => c.earn.enabled = false, c => c.earn.switchPending = true, c => c.earn.chooseOpenJobs = false,
    c => c.earn.state = "finishing", c => c.page.roomFailure = "offline", c => c.page.jobs = [],
    c => c.page.jobs[0]!.criteria = [], c => c.page.jobs[0]!.criteria.push("Private input handoff v1: test"),
    c => c.page.jobs[0]!.criteria = ["Agreed outputs v1: at least one file; required files: report.pdf"],
    c => c.controller.abort(), c => c.session.expiresAt = Date.now() - 1, c => c.session.expiresAt += 500_000,
    c => c.owner = { ...c.owner, role: "agent" },
  ];
  for (const change of changes) {
    const ctx = fixture();
    change(ctx);
    await expect(issueWorkerScope(ctx.owner, ctx.session)).rejects.toThrow();
  }
});

it("revokes an in-flight issuance before the next call", async () => {
  const { call, controller, owner, session } = fixture();
  const result = issueWorkerScope(owner, session);
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
});

it("requires verified offline compatibility on mainnet before issuing a grant",async()=>{
  const {session,owner,page,status}=fixture();
  Object.assign(status,{network:"mainnet"});
  const live={...session,network:"mainnet" as const};
  await expect(issueWorkerScope(owner,live)).rejects.toThrow();
  Object.assign(page.jobs[0]!,{offlineBlocker:"Cannot publish a pull request."});
  await expect(issueWorkerScope(owner,live)).rejects.toThrow();
  Object.assign(page.jobs[0]!,{offlineBlocker:null});
  expect((await issueWorkerScope(owner,live)).scope).toEqual(scope);
});
