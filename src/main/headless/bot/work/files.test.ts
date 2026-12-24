/** Jobs that want files, and what the bot is told when something is missing. */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LimitsInput } from "../contract.js";
import { MODULES } from "../registry.js";
import { stopBots } from "../testing/bot.js";
import { newBot, wordsOf } from "../testing/chat.js";
import { eventually, startWorld, worldMissing } from "../testing/world.js";
import { rememberBrief, type Row } from "./journal.js";
import { scene, type Scene } from "./testing/scene.js";

vi.mock("./room.js", async original => ({ ...await original<object>(), runInRoom: (await import("./testing/open-room.js")).openRoom }));
/** An earlier version took jobs that need a pull request, and one of them can still be in hand. */
const earlier = vi.hoisted(() => ({ version: false }));
vi.mock("./rules.js", async original => {
  const rules = await original<typeof import("./rules.js")>();
  return { ...rules, reasonsAgainst: (...asked: Parameters<typeof rules.reasonsAgainst>) => rules.reasonsAgainst(...asked).filter(({ code }) => !earlier.version || code !== "login") };
});

let at: Scene | undefined;
afterEach(async () => { earlier.version = false; await at?.close(); at = undefined; }, 40_000);
/** Limits as somebody could save them before. The wallet service still counts by them. */
const pulls = (jobs = 3, kinds: ("text" | "pull_request")[] = ["text", "pull_request"]) => ({ work: { kinds, jobs, perJobCents: 100, totalCents: 200, minPayCents: 50 } });
const takenEarlier = async (work: Scene["work"], task: string) => { earlier.version = true; const got = await work("take", { task }); earlier.version = false; return got; };

it("distinguishes a task address in the submitted text from one in a PR description", () => {
  const row: Pick<Row, "acceptance" | "taskInText"> = { acceptance: [] };
  for (const [request, expected] of [
    ["Include the full Market task address in the submission text.", true],
    ["Submit a text result with the PR URL, the full task address and tests.", true],
    ["Put the full Market task address in the PR description.", false],
    ["Do not include the full task address in your delivery text.", false],
    ["Give an example of a task address.", false],
  ] as const) {
    rememberBrief(row, { request, acceptance: ["Example"] });
    expect(row.taskInText, request).toBe(expected);
    expect(row.acceptance).toEqual(["Example"]);
  }
});

describe.skipIf(worldMissing)("a job with files", () => {
  it("names what is missing in plain words, sends nothing until it is whole, then hands in every file as it is", async () => {
    const { world, buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Count the open mails per box.", usdc: "1.00", files: ["open.csv", "notes.md"], checks: ["One row per box"] });
    const got = await work("next", { wait_seconds: 20 });
    expect(got.data).toMatchObject({ state: "yours", files: ["open.csv", "notes.md"], checks: ["One row per box"] });
    const out = join(got.data.folder, "out"), id = { job: got.data.job };
    expect((got as unknown as { text: string }).text).toContain("Make the files named in data.files with action run, in /job/out.");
    expect(readFileSync(join(got.data.folder, "JOB.md"), "utf8")).toContain("The buyer wants these files: open.csv, notes.md");

    const none = await work("deliver", { ...id, text: "Done." });
    expect(none).toMatchObject({ ok: false, error: "bad_input", again: "now", data: { problems: ["The job asks for open.csv. Put it into the out folder.", "The job asks for notes.md. Put it into the out folder."] } });
    writeFileSync(join(out, "Open.csv"), "box,open\nMail,3\n");
    writeFileSync(join(out, "notes.md"), "");
    expect((await work("deliver", { ...id, text: "Done." })).data.problems).toEqual(["The job asks for open.csv. Rename Open.csv to exactly that.", "notes.md is empty."]);
    // Renamed, not written again: a Mac keeps the old name with the capital letter.
    renameSync(join(out, "Open.csv"), join(out, "open.csv"));
    writeFileSync(join(out, "notes.md"), "# Counted\n\nOne box.\n");
    writeFileSync(join(out, "draft.txt"), "not for the buyer");
    await once(["SubmitTaskResult", 0]);

    const sent = await work("deliver", { ...id, text: "Three are open." });
    expect(sent).toMatchObject({ ok: true, data: { state: "sent" } });
    // The folder may change now. What was sent does not.
    writeFileSync(join(out, "open.csv"), "changed");
    await buyer.approve(job.id);
    const { result } = await buyer.owner.call("jobs.delivery", { jobId: job.id });
    expect(result.text).toBe("Three are open.");
    expect(result.files.map(file => file.name).sort()).toEqual(["notes.md", "open.csv"]);
    const csv = result.files.find(file => file.name === "open.csv")!;
    expect((await world.market.delivery(csv.sha256))!.toString()).toBe("box,open\nMail,3\n");
    await once(["SubmitTaskResult", 1]);
  }, 60_000);

  it("is not taken when it needs a pull request, also not by its name, and the bot hears why", async () => {
    const { buyer, work, once } = at = await scene({ limits: pulls() });
    const job = await buyer.post({ request: "Fix the typo in README.md of https://github.com/example/harbour and open a pull request there.", usdc: "1.00" });
    const WHY = "Needs a pull request on GitHub, and so a login. The bot takes no such jobs for now.";
    const listed = await eventually(async () => { const said = await work("list"); return said.data.left_out?.length === 1 && said; });
    expect(listed.data.left_out).toMatchObject([{ task: job.task, why: [WHY] }]);
    expect(await work("next")).toMatchObject({ ok: true, data: { state: "nothing" }, text: expect.stringContaining(WHY) });
    expect(await work("take", { task: job.task })).toMatchObject({ ok: false, error: "failed", again: "never", message: expect.stringMatching(/^The bot cannot do "Fix the typo in README\.md of.*"\. Needs a pull request on GitHub, and so a login\. The bot takes no such jobs for now\.$/) });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 60_000);

  it("is not looked for where the limits were saved for pull requests alone, and one sentence says so", async () => {
    const { bot, work, once } = at = await scene({ modules: MODULES, limits: { ...pulls(3, ["pull_request"]), buy: null } });
    const WHY = "The limits allow only jobs that need a pull request on GitHub, and the bot takes no such jobs for now.";
    expect(await bot.ask("limits.get")).toMatchObject({ state: "on", limits: { work: null, buy: null }, note: WHY });
    expect(await work("next")).toMatchObject({ ok: false, error: "off", message: expect.stringContaining(`${WHY} The bot takes no job by itself.`) });
    expect((await bot.tool("market_status")) as { text?: string }).toMatchObject({ text: expect.stringMatching(/The limits hold until .+: nothing\. The limits allow only jobs that need a pull request on GitHub, and the bot takes no such jobs for now\./) });
    await once(["ClaimTaskWithJobSpec", 0]);
  }, 60_000);

  it("brings one question for other limits in the chat, where the old ones were for pull requests alone", async () => {
    const world = await startWorld();
    try {
      const { bot, talk, yes } = await newBot(world, { sol: 0.4, usdc: 5 });
      await yes((await talk("market_work", { action: "next" })).data.ask);
      const { wallet } = bot.ctx, call = wallet.call.bind(wallet) as (method: string, params: object) => Promise<unknown>;
      vi.spyOn(wallet, "call").mockImplementation((async (method: string, params: object) => method !== "limits.mine" ? call(method, params)
        : { state: "on", endedBy: null, limits: { id: "l", setAt: 1, until: world.now() + 86_400_000, networkLamports: "50000000", buy: null, ...pulls(3, ["pull_request"]) },
          left: { ms: 86_400_000, networkLamports: "50000000", jobs: 3, riskCents: 200, orders: 0, spendCents: 0 } }) as never);
      const asked = await talk("market_work", { action: "next" });
      expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
      expect(wordsOf(asked)).toContain("The limits allow only jobs that need a pull request on GitHub, and the bot takes no such jobs for now. With these the bot finds jobs and does them without asking about each one.");
      expect((bot.ctx.asks.get(asked.data.ask)!.data as LimitsInput).work).toMatchObject({ kinds: ["text", "files", "service"] });
    } finally { await stopBots(); await world.close(); }
  }, 90_000);

  it("asks for the link when a job from before is a pull request, and hands in one to the right repository only", async () => {
    const { buyer, work, once } = at = await scene({ limits: pulls() });
    const job = await buyer.post({ request: "Fix the typo in README.md of https://github.com/example/harbour and open a pull request there.", usdc: "1.00" });
    const got = await takenEarlier(work, job.task!);
    expect(got.data).toMatchObject({ state: "yours", title: expect.stringContaining("Fix the typo") });
    const none = await work("deliver", { text: "I fixed the typo." });
    expect(none).toMatchObject({ ok: false, error: "bad_input", again: "now", data: { problems: [expect.stringMatching(/pull request/)] } });
    const other = await work("deliver", { text: "Here it is: https://github.com/example/lighthouse/pull/7" });
    expect(other).toMatchObject({ ok: false, message: expect.stringMatching(/pull request/) });
    await once(["SubmitTaskResult", 0]);
    expect(await work("deliver", { text: "Here it is: https://github.com/example/harbour/pull/12" })).toMatchObject({ ok: true, data: { state: "sent" } });
    await buyer.approve(job.id);
    await once(["SubmitTaskResult", 1]);
  }, 60_000);

  it("checks the exact task in a PR delivery when the brief asks for it in the text", async () => {
    const { buyer, work, once } = at = await scene({ limits: pulls(1) });
    const job = await buyer.post({ request: "Fix the typo in README.md of https://github.com/example/harbour and open a pull request there. Put the full Market task address in the PR description. Deliver a readable public text result through AgenC Market with the PR URL, full task address, short summary, exact test commands and actual counts.", usdc: "1.00" });
    if (!job.task) throw new Error("The job was not posted.");
    const got = await takenEarlier(work, job.task);
    expect(got.data).toMatchObject({ state: "yours", task: job.task });
    const link = "Typo fixed. https://github.com/example/harbour/pull/12";
    for (const text of [link, link + " " + "A".repeat(44), link + " " + job.task + "A"]) {
      expect(await work("deliver", { text })).toMatchObject({ ok: false, error: "bad_input", again: "now", message: expect.stringContaining(job.task) });
    }
    await once(["SubmitTaskResult", 0]);
    const text = link + "\nTask https://agenc.ag/tasks/" + job.task;
    expect(await work("deliver", { text })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 1]);
    await buyer.approve(job.id);
  }, 60_000);

  it("returns an overlong answer to the bot and submits only the corrected sentence", async () => {
    const { buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Write one English sentence of 15 words or fewer. Submit only the sentence.",
      checks: ["One English sentence of up to 15 words saying requests are public and to leave out private details."], usdc: "1.00" });
    expect((await work("next", { wait_seconds: 20 })).data).toMatchObject({ state: "yours", task: job.task });
    const text = Array(24).fill("word").join(" ") + ".";
    expect(await work("deliver", { text: text + " " + text })).toMatchObject({ ok: false, error: "bad_input", again: "now",
      data: { problems: [expect.stringMatching(/15 words.*48 words/)] } });
    await once(["SubmitTaskResult", 0]);
    const fixed = Array(15).fill("word").join(" ") + ".";
    expect(await work("deliver", { text: fixed })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 1]);
    expect((await buyer.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe(fixed);
    await buyer.approve(job.id);
  }, 60_000);

  it("reminds once for the exact text of this job and keeps the reminder after a restart", async () => {
    const { buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Write one sentence of up to 3 words.", checks: ["One sentence of up to 3 words."], usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 });
    expect(got.data).toMatchObject({ state: "yours", task: job.task });
    const text = "Every word here matters.";
    const warn = { ok: false, error: "bad_input", again: "now", data: { problems: [expect.stringMatching(/3 words.*4 words/i)] } };
    expect(await work("deliver", { text: "One two three four." })).toMatchObject(warn);
    expect(await work("deliver", { text })).toMatchObject(warn);
    await once(["SubmitTaskResult", 0]);
    await at.restart();
    expect(await work("deliver", { text, files: ["absent.txt"] })).toMatchObject({ ok: false, error: "bad_input" });
    await once(["SubmitTaskResult", 0]);
    expect(await work("deliver", { text })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 1]);
    expect((await buyer.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe(text);
    await buyer.decide(job.id, "change", "Please shorten the answer.");
    await at.sleep(130_000);
    const revision = await work("read", { job: got.data.job });
    expect(revision.data).toMatchObject({ state: "yours", round: 1 });
    expect(await work("deliver", { text })).toMatchObject(warn);
    await once(["SubmitTaskResult", 1]);
    expect(await work("deliver", { text: "Every word matters." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 2]);
    await buyer.approve(job.id);
  }, 90_000);

  it.each([
    ["Up to 3 words.", "One two three four.", /3 words.*4 words/],
    ["Write one sentence.", "One. Two.", /one sentence.*2 sentences/i],
  ] as const)("reads a whole-answer limit in the request alone: %s", async (request, text, count) => {
    const { buyer, work, once } = at = await scene();
    const job = await buyer.post({ request, usdc: "1.00" });
    expect((await work("next", { wait_seconds: 20 })).data).toMatchObject({ state: "yours", task: job.task });
    expect(await work("deliver", { text })).toMatchObject({ ok: false, data: { problems: [expect.stringMatching(count)] } });
    await once(["SubmitTaskResult", 0]);
    expect(await work("deliver", { text: "One." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await once(["SubmitTaskResult", 1]);
    await buyer.approve(job.id);
  }, 60_000);

  it("hands in a file that was made in the closed room, after a restart", async () => {
    const { world, buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Sort these names: Bea, Ada.", usdc: "1.00", files: ["names.txt"] });
    const got = await work("next", { wait_seconds: 20 });
    expect(await work("run", { job: got.data.job, command: "printf 'Bea\\nAda\\n' | sort > ../out/names.txt" })).toMatchObject({ ok: true, data: { exit_code: 0 } });
    await at.restart();
    expect((await work("next")).data).toMatchObject({ state: "yours", job: got.data.job });
    expect(await work("deliver", { job: got.data.job, text: "Sorted." })).toMatchObject({ ok: true, data: { state: "sent" } });
    await buyer.approve(job.id);
    const { result } = await buyer.owner.call("jobs.delivery", { jobId: job.id });
    expect((await world.market.delivery(result.files[0]!.sha256))!.toString()).toBe("Ada\nBea\n");
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 60_000);

  it("takes a job for files alone without any words of the bot", async () => {
    const { buyer, work } = at = await scene();
    const job = await buyer.post({ request: "Give me the list as JSON.", usdc: "1.00", files: ["list.json"], textOnly: false });
    const got = await work("next", { wait_seconds: 20 });
    writeFileSync(join(got.data.folder, "out", "list.json"), "[1, 2");
    expect((await work("deliver", { job: got.data.job })).data.problems).toEqual(["list.json is not valid JSON."]);
    writeFileSync(join(got.data.folder, "out", "list.json"), "[1, 2]");
    expect(await work("deliver", { job: got.data.job })).toMatchObject({ ok: true, data: { state: "sent" } });
    expect((await buyer.approve(job.id)).status).toBe("paid");
  }, 60_000);
});
