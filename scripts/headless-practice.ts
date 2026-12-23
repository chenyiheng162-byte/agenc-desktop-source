// Standalone Linux acceptance test. Never bundled into the live market executable.
// Every owner decision below belongs to a fresh, throwaway LiteSVM wallet.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { connectWallet, type WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import { prepareWorkReview } from "../src/main/headless/workerReview.js";
import { issueWorkerScope } from "../src/main/headless/workerIssuer.js";
import type { WorkerScope } from "../src/main/headless/workerScope.js";
import pin from "../packaging/wallet-service.json";

const base = dirname(fileURLToPath(import.meta.url));
const service = join(base, "agenc-wallet/service.mjs");
const tools = join(base, "lib/market.mjs");
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const log = (event: string, data: object = {}) => console.log(JSON.stringify({ network: "sandbox", event, ...data }));
const children = new Set<ChildProcess>();
let step = "startup";

async function until<T>(get: () => Promise<T | undefined>, limit = 20_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const value = await get();
    if (value !== undefined) return value;
    await delay(300);
  }
  throw new Error("Timed out waiting for " + step);
}

async function close(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.stdin?.end();
    const limit = setTimeout(() => child.kill("SIGKILL"), 6000);
    try { await exited; } finally { clearTimeout(limit); }
  }
  children.delete(child);
}

const codeTask = "Write only one Python function def normalize(s) that returns a new string. Normalize whitespace by splitting s on arbitrary whitespace and joining words with a single ASCII space. Apply Unicode casefold(), not lower(). Examples: '   HELLO    Straße  ' becomes 'hello strasse', and whitespace alone becomes the empty string. No imports.";
const greetingTask = "Write one short, friendly sentence welcoming a new neighbour.";
function offline(mode: "preflight" | "generate" | "verify", input: string) {
  // The inference worker receives only the verified practice brief, never the socket or grant.
  return execFileSync("/usr/bin/python3", ["-I", "-B", join(base, "headless-worker-lab.py"), mode], {
    cwd: "/", env: { HOME: "/tmp", PATH: "/usr/bin:/bin" }, input, encoding: "utf8",
    maxBuffer: 4096, timeout: 124000, stdio: ["pipe", "pipe", "inherit"],
  }).trim();
}

// The mock owner and the scoped MCP process have separate transports. Only this
// test knows the owner token. The operation journal survives a client restart.
async function practice(root: string, coding: boolean, agentBuyer: boolean, nativeAnswer?: string) {
  assert.equal(hash(readFileSync(service)), pin.bundle.sha256);
  assert.equal(hash(readFileSync(join(base, "testing-assets/agenc_coordination.so"))),
    "fa56b36b9175f7c1424c8119385e88ee116320d9ab08dc3f590ef662580b5e35");
  let verifiedAssets = "";
  if (coding) {
    step = "preflight";
    verifiedAssets = offline("preflight", codeTask);
    assert.match(verifiedAssets, /^[0-9a-f]{64}$/);
    // The practice providers poll every three seconds. Prove the worker
    // can solve this sample before the buyer opens the race. The draft is
    // discarded. A held job gets a fresh inference from its verified brief.
    step = "qualify the isolated worker";
    const trial = offline("generate", codeTask);
    assert.equal(offline("verify", trial), "six-passed");
    log("worker_qualified", { tests: 6, draftRetained: false });
  }
  const env = { HOME: root, TMPDIR: root, PATH: dirname(process.execPath) + ":/usr/bin:/bin" };
  const socketPath = join(root, "sandbox.sock");
  const journal = join(root, "operations");
  mkdirSync(journal, { mode: 0o700 });
  const setting = join(root, "practice.json");
  writeFileSync(setting, '{"takeJobsFromOthers":true}', { flag: "wx" });
  const ownerToken = randomBytes(32).toString("hex");
  const installation = { id: randomUUID(), journal };
  const answerFile = join(root, "answer.txt");
  const receiptFile = join(root, "served.json");
  if (nativeAnswer) writeFileSync(answerFile, nativeAnswer, { flag: "wx", mode: 0o600 });
  const wallet = spawn(process.execPath, [service, "serve", "--network", "sandbox", "--data-dir", join(root, "practice"), "--socket", socketPath],
    { cwd: root, env: nativeAnswer ? { ...env, AGENC_WALLET_EARN_DEBUG: "1" } : env, stdio: ["pipe", "pipe", "pipe"] });
  children.add(wallet);
  const lifecycle: { event: string; task: string }[] = [];
  if (nativeAnswer) {
    createInterface({ input: wallet.stderr }).on("line", line => {
      try {
        const event = JSON.parse(line.slice(line.indexOf("{")));
        if (["task.claimed", "task.submitted"].includes(event.event) && typeof event.task === "string") {
          lifecycle.push({ event: event.event, task: event.task });
          log(event.event, { task: event.task });
        }
      } catch { /* Other diagnostics stay private. */ }
    });
  } else wallet.stderr.resume();
  const first = createInterface({ input: wallet.stdout })[Symbol.asyncIterator]();
  // Only the supplied greeting uses a fixture. For code the wallet probes
  // the installed runtime and isolation before it will accept a claim.
  // The sandbox house buyer has exactly one fixed public request. The command
  // receives no wallet authority. Only data read from the draft can be emitted.
  const nativeRunner = [process.execPath, fileURLToPath(import.meta.url)];
  const isolatedPython = ["/usr/bin/python3", "-I", "-B", join(base, "headless-worker-lab.py")];
  wallet.stdin.write(JSON.stringify({
    ownerToken, unlockSecret: randomBytes(32).toString("base64"),
    earn: { chosenRoomSetting: setting, executor: {
      mode: "sandboxed", jobRoom: true, envAllowlist: [],
      readiness: { argv: nativeAnswer ? [...nativeRunner, "--check-answer", answerFile, hash(nativeAnswer)] : coding ? [...isolatedPython, "room-check", verifiedAssets]
        : [process.execPath, "-e", "process.exit(typeof TextEncoder === 'function' ? 0 : 1)"] },
      // This is a manually selected job. Never supply the greeting if the
      // service tries to execute a coding request outside the selected path.
      argv: nativeAnswer ? [...nativeRunner, "--return-answer", answerFile, hash(nativeAnswer), receiptFile, "{task}", "{prompt}"] : coding ? [...isolatedPython, "unselected", "{prompt}"] :
        [process.execPath, "-e", "process.stdout.write('Welcome to the neighbourhood!')", "{prompt}"], timeoutMs: 30000,
    } },
  }) + "\n");
  const reply = await first.next();
  assert.ok(!reply.done, "Practice wallet did not start");
  const info = JSON.parse(reply.value);
  assert.equal(info.network, "sandbox");
  assert.equal(info.socket, socketPath);
  assert.equal(info.ready, true);
  const owner = await connectWallet({ socketPath, token: ownerToken });
  assert.equal(owner.role, "owner");
  try {
    const overview = await owner.call("overview", {});
    assert.equal(overview.network, "sandbox");
    if (nativeAnswer) {
      step = "local automatic earning";
      const { id } = await owner.call("agents.create", { name: "Practice local writer" });
      await owner.call("agents.fund", { agentId: id, amount: { usdCents: 2000 } });
      // The pinned wallet shares its daily limit with refill policy. A zero
      // target keeps that limit active while prohibiting automatic top-ups.
      const policy = { askAboveCents: 500, refill: { enabled: true, topUpToCents: 0, perDayCents: 500 } };
      const configured = await owner.call("agents.setPolicy", { agentId: id, policy });
      assert.deepEqual(configured.policy, policy);
      // The built-in practice buyer posts on its first three-second tick.
      // Start discovery only once the house has had a turn to publish.
      await delay(5000);
      const funding = await owner.call("earn.quote", { agentId: id });
      if (funding.requiresApproval) await owner.call("earn.approveFunding", { quoteId: funding.quoteId });
      const seller = await owner.call("earn.set", { agentId: id, enabled: true, minPayCents: 1 });
      assert.ok(seller.earn.enabled && !seller.earn.chooseOpenJobs);
      log("local_earning_started", { answerHash: hash(nativeAnswer), fresh: true });
      step = "stop new claims after this submission";
      await until(async () => lifecycle.some(item => item.event === "task.submitted") || undefined, 30000);
      assert.equal((await owner.call("work.choose", { agentId: id, manual: true })).manual, true);
      step = "automatic settlement";
      await until(async () => {
        const current = (await owner.call("overview", {})).agents.find(agent => agent.id === id);
        assert.ok(current && current.earn.jobsDone <= 1 && current.earn.state !== "error");
        return current.earn.jobsDone === 1 ? true : undefined;
      }, 135000);
      await owner.call("earn.set", { agentId: id, enabled: false });
      step = "verify paid delivery";
      const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
      assert.equal(receipt.hash, hash(nativeAnswer));
      assert.deepEqual(lifecycle, ["task.claimed", "task.submitted"].map(event => ({ event, task: receipt.task })));
      const { jobs } = await owner.call("jobs.list", { role: "working", agentId: id });
      const paid = jobs.filter(job => job.task === receipt.task && job.request === greetingTask && job.status === "paid");
      assert.equal(paid.length, 1, "The task must have a matching paid record.");
      const full = (await owner.call("jobs.delivery", { jobId: paid[0]!.id })).result;
      assert.ok(full.verified && !full.textTruncated && !full.files.length && full.text === nativeAnswer);
      const entries = (await owner.call("activity.list", {})).activity.filter(row => row.agentId === id);
      assert.equal(entries.filter(row => row.kind === "allowance").length, 1);
      assert.equal(entries.filter(row => row.kind === "earned").length, 1);
      assert.equal((await owner.call("approvals.list", {})).approvals.length, 0);
      log("native_job_paid", { task: receipt.task, answerHash: hash(full.text), perActionOwnerDecisions: 0, topUpTarget: 0 });
      return;
    }
    // Ephemeral test verifier. It signs only independent owner review
    // statements for this fresh sandbox, never a blockchain transaction.
    const reviewer = generateKeyPairSync("ed25519");
    const capabilities = overview.capabilities;
    assert.ok(capabilities?.includes("scoped-work") && capabilities.includes("chosen-work") && capabilities.includes("own-delivery-v2"));
    log("wallet_ready", { fresh: true, node: process.version });
    async function open(agentId: string, scope?: WorkerScope, readOnly = false) {
      const controller = new AbortController();
      const issued = scope ? await issueWorkerScope(owner, {
        agentId, scope, network: "sandbox", expiresAt: Date.now() + 120000, signal: controller.signal,
      }) : null;
      const grant = issued ?? { agentId, network: "sandbox", access: readOnly ? "read" : "trade", capabilities,
        ...(!readOnly && { installation }), expiresAt: Date.now() + 360000 };
      // The pinned service exposes one scoped credential per agent. This ephemeral
      // test grant never enters argv, the environment, MCP input, logs or disk.
      const agentToken = createHmac("sha256", ownerToken).update("agent:" + agentId).digest("hex");
      const server = spawn(process.execPath, [tools, "--agent-channel"], {
        cwd: root, env, stdio: ["pipe", "pipe", "pipe", "pipe"],
      });
      children.add(server);
      server.stderr.resume();
      const channel = server.stdio[3] as import("node:stream").Writable;
      controller.signal.addEventListener("abort", () => channel.end(), { once: true });
      channel.write(JSON.stringify({ ...grant, agentToken, socketPath }) + "\n");
      const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
      let sequence = 0;
      const send = (packet: object) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
      async function rpc(method: string, params: object) {
        const id = ++sequence;
        send({ method, id, params });
        for (;;) {
          const answer = await lines.next();
          assert.ok(!answer.done, "Practice MCP stopped");
          const record = JSON.parse(answer.value);
          if (record.id !== id) continue;
          assert.ok(!record.error, "MCP request failed");
          return record.result;
        }
      }
      await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agenc-practice", version: "1" } });
      send({ method: "notifications/initialized" });
      const names = (await rpc("tools/list", {})).tools.map((x: {name: string}) => x.name);
      if (scope) assert.deepEqual(names, ["market_work"]);
      else assert.ok(names.includes("market_work") && names.includes("market_hire") === !readOnly && !names.includes("market_offer"));
      return {
        issued,
        async tool(name: string, args: object) {
          const result = await rpc("tools/call", { name, arguments: args });
          const value = result.structuredContent;
          assert.ok(value, "Missing structured MCP result");
          assert.deepEqual(value, JSON.parse(result.content[0].text));
          return value;
        },
        async refused(id: string) {
          const client = await connectWallet({ socketPath, token: agentToken, actAs: agentId });
          try {
            assert.equal(client.role, "agent");
            await assert.rejects(client.call("work.decide", { id, approve: true }), { code: "NOT_ALLOWED" });
          } finally { client.close(); }
        },
        close: () => { controller.abort(); return close(server); },
      };
    }

    if (agentBuyer) {
      step = "prepare budgeted buyer";
      const { id } = await owner.call("agents.create", { name: "Practice budgeted buyer" });
      await owner.call("agents.fund", { agentId: id, amount: { usdCents: 1200 } });
      await owner.call("agents.setBudget", { agentId: id, perDayCents: 500 });
      const agent = await open(id);
      step = "agent hire";
      const listing = (await agent.tool("market_find", { query: "haiku" })).services?.[0];
      assert.ok(listing?.id);
      const order = { operation_id: randomUUID(), service: listing.id, request: "A haiku about the sea." };
      const placed = await agent.tool("market_hire", order);
      assert.ok(placed.ok && placed.job?.job_id);
      await agent.close();
      const resumed = await open(id);
      const recovered = await resumed.tool("market_hire", order);
      assert.equal(recovered.job?.job_id, placed.job.job_id);
      const jobId = placed.job.job_id;
      log("budgeted_hire", { sameJob: true, clientRestarted: true });
      step = "agent review";
      const status = await resumed.tool("market_status", { job_id: jobId, wait: true });
      assert.equal(status.job?.status, "delivered");
      const review = status.job.review;
      const receipt = (await owner.call("jobs.delivery", { jobId })).result;
      assert.ok(review?.quote_id && receipt.verified && !receipt.textTruncated && !receipt.files.length);
      assert.equal(review.delivery_hash, receipt.hash);
      assert.equal(status.job.delivery.untrusted_content, receipt.text);
      assert.match(receipt.text ?? "", /A haiku about the sea\./);
      const proposal = { job_id: jobId, action: "approve" };
      step = "agent stale quote";
      const rejected = await resumed.tool("market_review", { ...proposal, quote_id: "0".repeat(64) });
      assert.equal(rejected.ok, false);
      const refreshed = (await resumed.tool("market_status", { job_id: jobId })).job;
      assert.equal(refreshed.status, "delivered");
      assert.equal(refreshed.review.delivery_hash, receipt.hash);
      assert.equal(refreshed.delivery.untrusted_content, receipt.text);
      assert.equal(refreshed.review.round, review.round);
      step = "require full inspection";
      const unread = await resumed.tool("market_review", { ...proposal, quote_id: refreshed.review.quote_id });
      assert.equal(unread.ok, false);
      assert.match(unread.message, /Read the complete current delivery/);
      step = "read delivery bytes";
      const read = await resumed.tool("market_job", { jobId, action: "readDeliveryChunk", part: "text", offset: 0 });
      assert.ok(read.ok && read.acknowledged && read.chunk.part === "text" && read.chunk.offset === 0);
      const bytes = Buffer.from(read.chunk.base64, "base64");
      assert.equal(bytes.length, read.chunk.totalBytes);
      assert.equal(read.all_parts_received, true);
      assert.equal(read.next_offset, null);
      assert.equal(read.chunk.binding.deliveryHash, refreshed.review.delivery_hash);
      assert.equal(read.chunk.binding.round, refreshed.review.round);
      assert.ok(bytes.equals(Buffer.from(receipt.text!)));
      log("agent_inspected", { bytes: bytes.length, previewAloneRefused: true, staleQuoteRefused: true });
      step = "agent settlement";
      const paid = await resumed.tool("market_review", { ...proposal, quote_id: refreshed.review.quote_id });
      assert.equal(paid.job?.status, "paid");
      assert.equal((await owner.call("approvals.list", {})).approvals.length, 0);
      await resumed.close();
      log("budgeted_hire_paid", { staleQuoteRefused: true, ownerPrompts: 0 });
      return;
    }

    step = "practice worker setup";
    const { id: agentId } = await owner.call("agents.create", { name: "Practice writer" });
    await owner.call("work.choose", { agentId, manual: true });
    await owner.call("agents.fund", { agentId, amount: { usdCents: 2000 } });
    await owner.call("agents.setBudget", { agentId, perDayCents: 500 });
    const funding = await owner.call("earn.quote", { agentId });
    if (funding.requiresApproval) await owner.call("earn.approveFunding", { quoteId: funding.quoteId });
    await owner.call("earn.set", { agentId, enabled: true, minPayCents: 1 });
    const worker = await open(agentId, undefined, true);
    const buyerId = (await owner.call("agents.create", { name: "Practice buyer" })).id;
    const buyer = await open(buyerId);
    const request = coding ? codeTask : greetingTask;
    let postedJob: string | undefined;
    if (coding) {
      step = "post";
      const posting = buyer.tool("market_post", { operation_id: randomUUID(), request, reward_usd: 1 });
      const approval = await until(async () => (await owner.call("approvals.list", {})).approvals[0]);
      await owner.call("approvals.decide", { approvalId: approval.id, approve: true });
      const posted = await posting;
      assert.ok(posted.ok && posted.job.job_id && posted.job.request === request);
      postedJob = posted.job.job_id;
      log("code_posted", { requestSha256: hash(request) });
    }

    step = "open job";
    const job = await until(async () => {
      const result = await worker.tool("market_work", { action: "list" });
      return result.jobs?.find((item: { request: string }) => item.request === request);
    });
    assert.ok(job.task && job.request === request);
    assert.deepEqual(job.acceptance, ["Agreed outputs v1: text-only delivery allowed; no required files"]);
    const task = job.task;
    log("verified_job", { title: job.title, requestSha256: hash(job.request) });
    let delivery = "";
    if (!coding) {
      delivery = readFileSync(0, "utf8").trim();
      assert.ok(/^Welcome\b[a-zA-Z ,'-]{6,145}[.!]$/i.test(delivery), "Pipe in one short greeting beginning with Welcome");
    }
    for (const action of ["claim", "submit"] as const) {
      step = action;
      if (action === "submit" && coding) {
        step = "verify active job";
        const current = await worker.tool("market_work", { action: "list", task });
        assert.equal(current.held?.task ?? current.job?.task, task);
        assert.equal(current.held?.request ?? current.job?.request, request);
        assert.deepEqual(current.held?.acceptance ?? current.job?.acceptance, job.acceptance);
        step = "generate and test code";
        delivery = offline("generate", current.held?.request ?? current.job.request);
        assert.ok(delivery.startsWith("def normalize(") && delivery.length <= 1600);
        log("code_verified", { tests: 6, deliverySha256: hash(delivery) });
        step = action;
      }
      step = action + " scope";
      const proposal = await open(agentId, action === "claim" ? { action, task } : { action, task, textHash: hash(delivery) });
      const args = { action, task, ...(action === "submit" && { text: delivery }) };
      step = action + " quote";
      const result = await proposal.tool("market_work", args);
      assert.equal(result.outcome, "waiting", "Practice request did not produce a quote");
      assert.equal((await proposal.tool("market_work", args)).outcome, "closed");
      await proposal.close();
      step = action + " review";
      const quotes = await owner.call("work.pending", { scopedWork: true });
      const matches = quotes.filter(q => q.agentId === agentId && q.action === action && q.job.task === task);
      assert.equal(matches.length, 1);
      const quote = matches[0]!;
      if (action === "claim") assert.equal(quote.job.deposit.lamports, "5000000");
      else assert.equal(quote.job.resultHash, hash(delivery));
      await worker.refused(quote.id);
      step = action + " approval";
      assert.ok(proposal.issued && proposal.issued.network === "sandbox");
      const review = await prepareWorkReview(owner, proposal.issued, reviewer.publicKey, AbortSignal.timeout(30_000),
        action === "submit" ? delivery : undefined);
      const shown = JSON.parse(review.statement);
      assert.deepEqual(shown.quote, quote);
      assert.equal(shown.network, "sandbox");
      assert.equal(shown.scope.task, task);
      assert.equal(shown.scope.action, action);
      if (action === "submit") assert.equal(shown.delivery, delivery);
      const receipt = sign(null, Buffer.from(review.statement), reviewer.privateKey);
      assert.equal((await review.complete(receipt)).approved, true);
      await assert.rejects(review.complete(receipt));
      log("review_checked", { action, replayRefused: true, signer: "simulated owner" });
      log(action, { owner: "practice fixture", agentSelfApproval: "refused", ...(action === "submit" && { deliverySha256: hash(delivery) }) });
    }
    await worker.close();
    step = "practice buyer payment";
    if (postedJob) {
      await reviewFixture(owner, buyer.tool, postedJob, delivery);
      log("code_payment", { testsRepeated: 6, deliverySha256: hash(delivery) });
    }
    await until(async () => {
      const done = (await owner.call("overview", {})).agents.find(a => a.id === agentId)?.earn.jobsDone;
      return done === 1 ? done : undefined;
    }, 110_000);
    log("practice_job_paid", { jobsDone: 1 });
    step = "hire";
    const serviceId = (await buyer.tool("market_find", { query: "haiku" })).services?.[0]?.id;
    assert.ok(serviceId);
    const args = { operation_id: randomUUID(), service: serviceId, request: "A haiku about the sea." };
    const hiring = buyer.tool("market_hire", args);
    const approval = await until(async () => (await owner.call("approvals.list", {})).approvals[0]);
    await owner.call("approvals.decide", { approvalId: approval.id, approve: true });
    const hired = await hiring;
    assert.ok(hired.ok && hired.job?.job_id);
    await buyer.close();
    step = "recover purchase after restart";
    const resumed = await open(buyerId);
    const replay = await resumed.tool("market_hire", args);
    assert.equal(replay.job?.job_id, hired.job.job_id);
    log("hire_recovered", { sameJob: true, clientRestarted: true });
    step = "buyer review";
    await reviewFixture(owner, resumed.tool, hired.job.job_id);
    await resumed.close();
    log("practice_hire_paid", { deliveriesReviewed: 1 });
  } finally { owner.close(); }
}

async function reviewFixture(owner: WalletClient, tool: (method: string, args: object) => Promise<any>, jobId: string, expectedCode?: string) {
  const delivered = await tool("market_status", { job_id: jobId, wait: true });
  assert.equal(delivered.job.status, "delivered");
  assert.equal(delivered.job.review, undefined); // Orders funded from the main balance require the owner.
  const full = (await owner.call("jobs.delivery", { jobId })).result;
  assert.equal(full.verified, true);
  assert.ok(full.hash && full.text && !full.textTruncated && full.files.length === 0);
  if (expectedCode) {
    assert.equal(full.text, expectedCode);
    assert.equal(offline("verify", full.text), "six-passed");
  } else assert.match(full.text, /A haiku about the sea\./);
  assert.equal(full.text, delivered.job.delivery.untrusted_content);
  const { quote } = await owner.call("jobs.reviewRecord", { jobId, termsOnly: true });
  assert.ok(quote?.canPay && quote.claim && quote.claimGeneration && quote.submissionCount);
  assert.equal(quote.deliveryHash, full.hash);
  const shown = { jobId, claim: quote.claim, generation: quote.claimGeneration, round: quote.submissionCount,
    hash: full.hash, displayHash: hash(JSON.stringify([full.text, []])) };
  const decision = await owner.call("jobs.approve", { jobId, quoteId: quote.id, shown });
  assert.equal(decision.job.status, "paid");
}

function localDraft(input: string) {
  const value = input.trim();
  assert.ok(input.length < 300 && /^Welcome\b[a-zA-Z ,'-]{6,145}[.!]$/.test(value));
  assert.ok(!/\b(cannot|unable|failed|sorry)\b/i.test(value));
  return value;
}

async function main() {
  process.umask(0o077);
  const [command, file, digest, receipt, task, prompt] = process.argv.slice(2);
  if (command === "--check-answer" || command === "--return-answer") {
    assert.ok(file && digest && /^[a-f0-9]{64}$/.test(digest));
    const answer = localDraft(readFileSync(file, "utf8"));
    assert.equal(hash(answer), digest);
    if (command === "--check-answer") {
      assert.equal(process.argv.length, 5);
      return;
    }
    assert.ok(process.argv.length === 8 && receipt && task && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task));
    assert.ok(prompt && prompt.includes(greetingTask));
    writeFileSync(receipt, JSON.stringify({ task, hash: digest }), { flag: "wx", mode: 0o600 });
    process.stdout.write(answer);
    return;
  }
  const native = process.argv.length === 3 && command === "--native-earn";
  const coding = process.argv.length === 3 && process.argv[2] === "--offline-code";
  const agentBuyer = process.argv.length === 3 && process.argv[2] === "--budgeted-buyer";
  assert.ok(native || coding || agentBuyer || process.argv.length === 2, "Unsupported practice command");
  const root = realpathSync(mkdtempSync("/tmp/agenc-practice-"));
  const watchdog = setTimeout(() => { for (const c of children) c.kill(); }, coding ? 340000 : 185000);
  try {
    await practice(root, coding, agentBuyer, native ? localDraft(readFileSync(0, "utf8")) : undefined);
  } finally {
    clearTimeout(watchdog);
    for (const c of Array.from(children).reverse()) await close(c);
    rmSync(root, { force: true, recursive: true });
  }
  log("complete", { temporaryDirectoryRemoved: true });
}
void main().catch(error => {
  log("failed", { step, code: error.code ?? "ERROR", line: error.stack?.match(/\.mjs:(\d+):/)?.[1] });
  process.exitCode = 1;
});
