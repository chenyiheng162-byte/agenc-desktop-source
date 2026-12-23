import { afterEach, describe, expect, it } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { asOwner, eventually, guard, registerForWork, sampleLimits, startWorld, worldMissing, type BotHome, type TestLink, type World } from "./world.js";

let world: World;
let link: TestLink | undefined;
afterEach(async () => { await link?.close().catch(() => {}); link = undefined; await world?.close(); }, 30_000);

/** A bot that may take jobs, and its open wallet. */
async function worker(money = { sol: 1, usdc: 5 }): Promise<BotHome> {
  const home = await world.enrolledHome(money);
  link = await home.link();
  await registerForWork(link.owner, home.config.agentId, link.yes);
  await link.yes("limits.set", { agentId: home.config.agentId, limits: sampleLimits(world.now()) });
  return home;
}
async function claim({ config: { agentId } }: BotHome, task: string) {
  const { bot } = link!;
  await eventually(async () => (await bot.call("work.list", { agentId, task, scopedWork: true })).jobs.some(job => job.task === task), "the job on the list");
  const quote = await bot.call("work.quote", { agentId, task, action: "claim", scopedWork: true });
  return guard(bot, "work.apply", { id: quote.id });
}
async function deliver({ config: { agentId } }: BotHome, task: string, text: string) {
  const { bot } = link!;
  const held = await eventually(async () => (await bot.call("work.list", { agentId, scopedWork: true })).held, "the claimed job");
  expect(held.task).toBe(task);
  const { hash } = await bot.call("work.write", { agentId, task, text, claimId: held.claimId });
  const quote = await bot.call("work.quote", { agentId, task, action: "submit", expectedResultHash: hash, scopedWork: true });
  await guard(bot, "work.apply", { id: quote.id });
  return hash;
}
const paid = ({ config: { agentId } }: BotHome) => eventually(async () =>
  (await link!.bot.call("jobs.list", { agentId, role: "working" })).jobs.find((job: JobView) => job.status === "paid"), "the pay");

describe.skipIf(worldMissing)("the local marketplace", () => {
  it("lets one wallet post, another claim inside its limits, deliver and be paid once", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), worker()]);
    const before = await world.market.usdc(home.config.bot);
    const job = await buyer.post({ request: "Write one friendly sentence about a harbour.", usdc: "1.00" });
    expect(await claim(home, job.task!)).toEqual({ approved: true });
    expect(await world.market.usdc(home.config.bot)).toBe(before - 300_000n);
    await deliver(home, job.task!, "The harbour smiles at every boat that comes home.");
    const done = await buyer.approve(job.id);
    expect(done.status).toBe("paid");
    const mine = await paid(home);
    expect(mine.title).toContain("friendly sentence");
    expect(await world.market.usdc(home.config.bot)).toBe(before + 950_000n);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await world.market.count(step, "bot")).toBe(1);
    expect(await world.market.count("AcceptTaskResult", "buyer")).toBe(1);
  }, 60_000);

  it("goes on from the same folder after a kill -9 with a job in hand", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), worker()]);
    const job = await buyer.post({ request: "Name three colours of the sea.", usdc: "1.00" });
    await claim(home, job.task!);
    const down = link!.down;
    await world.killWallet(home.paths);
    expect(await down).toMatch(/ended/);
    link = await home.link();
    await deliver(home, job.task!, "Green, grey and a blue without a name.");
    await buyer.approve(job.id);
    await paid(home);
    for (const step of ["ClaimTaskWithJobSpec", "SubmitTaskResult"]) expect(await world.market.count(step, "bot")).toBe(1);
  }, 60_000);

  it("finds out by itself that a send landed whose answer was lost", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), worker()]);
    const job = await buyer.post({ request: "Name two kinds of rope.", usdc: "1.00" });
    await world.market.loseAnswers(1);
    await claim(home, job.task!).catch((error: Error) => error);
    const held = await eventually(async () => (await link!.bot.call("work.list", { agentId: home.config.agentId, scopedWork: true })).held, "the claim");
    expect(held.task).toBe(job.task);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);
  }, 60_000);

  it("sleeps three hours in the middle and delivers after it", async () => {
    world = await startWorld();
    const [buyer, home] = await Promise.all([world.party("buyer", { sol: 2, usdc: 50 }), worker()]);
    const { agentId } = home.config;
    const job = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await claim(home, job.task!);
    const held = await eventually(async () => (await link!.bot.call("work.list", { agentId, scopedWork: true })).held, "the claim");
    const { hash } = await link!.bot.call("work.write", { agentId, task: job.task!, text: "The tern.", claimId: held.claimId });
    const old = await link!.bot.call("work.quote", { agentId, task: job.task!, action: "submit", expectedResultHash: hash, scopedWork: true });
    const at = world.now();
    await world.sleep(3 * 3_600_000);
    expect(world.now() - at).toBeGreaterThan(3 * 3_600_000 - 1);
    await expect(guard(link!.bot, "work.apply", { id: old.id })).rejects.toThrow(/expired|new/i);
    await deliver(home, job.task!, "The tern.");
    await buyer.approve(job.id);
    await paid(home);
    expect(await world.market.count("SubmitTaskResult", "bot")).toBe(1);
  }, 60_000);

  it("hires a house service in SOL inside the limits", async () => {
    world = await startWorld();
    const home = await worker({ sol: 1, usdc: 5 });
    const { agentId } = home.config;
    const listing = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A short poem.", priceLamports: 10_000_000n, replyPrefix: "Quiet keys at dawn" });
    const made = await link!.bot.call("market.hire", { agentId, listing, request: "A poem about a pier.", idempotencyKey: "one", expectedPriceLamports: "10000000" });
    expect(made.approval).toBeNull();
    await eventually(async () => { await world.market.workOnce(); return (await link!.bot.call("jobs.get", { jobId: made.job.id })).job.status === "delivered"; }, "the delivery", 30_000);
    await expect(link!.bot.call("jobs.approve", { jobId: made.job.id })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect((await guard(link!.bot, "limits.mine", {})).left).toMatchObject({ orders: 4, spendCents: 900 });
  }, 60_000);

  it("puts a service on offer with a new quote when the seller's money moved after the first", async () => {
    world = await startWorld();
    const { owner, address, offer } = await world.party("seller", { sol: 2 }), ask = owner.call.bind(owner);
    const boats = { name: "Three boat names", summary: "Three names for your boat.", places: 5 };
    const listing = await offer({ ...boats, sol: 0.02 });
    let sent = 0;
    owner.call = (async (...call: Parameters<typeof ask>) => {
      if (call[0] === "earn.offer" && sent++ === 0) await world.market.setBalance(address, 1_000_000n);
      return ask(...call);
    }) as typeof owner.call;
    expect(await offer({ ...boats, sol: 0.05 })).toBe(listing);
    expect(sent).toBe(2);
  }, 60_000);

  it("refuses every owner step without the passphrase", async () => {
    world = await startWorld();
    const home = await world.enrolledHome({ sol: 1 });
    link = await home.link();
    const { agentId } = home.config;
    await expect(link.owner.call("wallet.withdraw", { to: home.config.bot, amount: "all" })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(link.owner.call("agents.setBudget", { agentId, perDayCents: 100 })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    const wrong = Buffer.alloc(32, 7).toString("base64");
    for (let i = 0; i < 5; i++) await expect(asOwner(link.owner, wrong)("agents.rename", { agentId, name: "X" })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(link.yes("agents.rename", { agentId, name: "X" })).rejects.toMatchObject({ code: "NOT_ALLOWED", message: expect.stringContaining("Try again in") });
    expect((await guard(link.owner, "owner.state", {})).waitUntil).toBeGreaterThan(world.now());
    await world.sleep(60_000);
    await expect(link.yes("agents.rename", { agentId, name: "Helper" })).resolves.toMatchObject({ name: "Helper" });
    const wide = { ...sampleLimits(world.now()), until: world.now() + 90 * 86_400_000 };
    await expect(link.yes("limits.set", { agentId, limits: wide })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }, 60_000);

  it("hires a service in USDC from the bot's wallet inside the limits, and leaves the owner's alone", async () => {
    world = await startWorld();
    const home = await worker({ sol: 1, usdc: 5 });
    const { agentId, bot, owner } = home.config;
    const listing = await world.market.addService({ name: "Haiku Writer", category: "writing", summary: "A short poem.", priceLamports: 10_000_000n, replyPrefix: "Quiet keys at dawn" }, 2);
    const before = { bot: await world.market.usdc(bot), sol: await world.market.balance(owner) };
    const made = await link!.bot.call("market.hire", { agentId, listing, request: "A poem about a pier.", idempotencyKey: "one", expectedMint: USDC_MINT, expectedPriceLamports: "2000000" });
    expect(made.approval).toBeNull();
    await eventually(async () => (await link!.bot.call("jobs.get", { jobId: made.job.id })).job.task, "the order on the chain", 30_000);
    expect(await world.market.usdc(bot)).toBe(before.bot - 2_000_000n);
    expect(await world.market.balance(owner)).toBe(before.sol);
    expect((await guard(link!.bot, "limits.mine", {})).left).toMatchObject({ orders: 4, spendCents: 800 });
  }, 60_000);
});
