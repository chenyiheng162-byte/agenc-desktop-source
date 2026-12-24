/** Code for a job, from the tool to the room and back, with the genuine wallet service. What the room itself holds is tried in room.test.ts. */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_TEXT } from "../contract.js";
import { eventually, worldMissing } from "../testing/world.js";
import { NOT_OUTSIDE, OTHERS_WORDS, RUN_ONLY_THERE } from "../words.js";
import { asked } from "./testing/open-room.js";
import { scene, type Scene } from "./testing/scene.js";

vi.mock("./room.js", async original => ({ ...await original<object>(), runInRoom: (await import("./testing/open-room.js")).openRoom }));

let at: Scene | undefined;
afterEach(async () => { await at?.close(); at = undefined; }, 40_000);
type Text = { text: string };
const NOT_RUN = "Nothing was run, and it is not run in your own shell either: a command is only for the job in hand, or for a delivery that was read here.";

describe.skipIf(worldMissing)("code for a job", () => {
  it("runs with the job in hand, and what it printed is handed in and paid", async () => {
    const { buyer, work, once } = at = await scene();
    const job = await buyer.post({ request: "Run this script and hand in what it prints:\nfor n in 1 2 3; do echo $((n * n)); done", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 }), id = { job: got.data.job as string }, { folder } = got.data;
    // The way to run it comes with the job, in the text and beside it, and in the file of the job.
    expect((got as unknown as Text).text).toContain(` ${RUN_ONLY_THERE} `);
    expect((got as unknown as Text).text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(got.data.run_code).toBe(`${RUN_ONLY_THERE} Give it job ${id.job} and command. There data.folder is /job: a command starts in /job/work, what came with the job is in /job/in, and files for the buyer go into /job/out. ${NOT_OUTSIDE}`);
    expect(readFileSync(join(folder, "JOB.md"), "utf8")).toContain(RUN_ONLY_THERE);
    // Nobody takes what is ours for the words of the buyer: it stands before the sentence about those. And no sentence names a folder of this computer to work in.
    const names = Object.keys(got.data);
    expect(["run_code", "deliver_by", "files"].map(name => names.indexOf(name) < names.indexOf("about"))).toEqual([true, true, true]);
    expect((got as unknown as Text).text).not.toContain(folder);

    const ran = await work("run", { ...id, command: "for n in 1 2 3; do echo $((n * n)); done" });
    expect(ran).toMatchObject({ ok: true, text: "The command ended with exit code 0. data.output is what it printed.", data: { state: "ended", ...id, exit_code: 0, about: OTHERS_WORDS, output: "1\n4\n9" } });
    expect(asked.at(-1)!.place).toEqual({ read: { "JOB.md": join(folder, "JOB.md"), in: join(folder, "in") }, write: { out: join(folder, "out"), work: join(folder, "work") } });
    // Without a name it is the job in hand. Every field may come, the unused ones empty.
    expect(await work("run", { command: "", packages: false, task: "", text: "" })).toMatchObject({ ok: true, data: { ...id, output: "1\n4\n9" } });
    expect(await work("run", { command: "exit 4", packages: true })).toMatchObject({ ok: true, data: { exit_code: 4 } });
    expect(asked.at(-1)!.packages).toBe(true);

    expect(await work("deliver", { ...id, text: ran.data.output })).toMatchObject({ ok: true, data: { state: "sent" } });
    // Handed in it may come back with a wish for changes. Once it is over, nobody works with that folder any more.
    expect(existsSync(join(folder, "work"))).toBe(true);
    await buyer.approve(job.id);
    expect((await buyer.owner.call("jobs.delivery", { jobId: job.id })).result.text).toBe("1\n4\n9");
    await eventually(async () => { await work("list"); return !existsSync(join(folder, "work")); }, "the end of the work folder", 30_000);
    expect(await work("run", { ...id, command: "echo late" })).toMatchObject({ ok: false, error: "gone", again: "never", message: `"Run this script and hand in what it prints" is over: Paid. ${NOT_RUN}` });
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 90_000);

  it("runs for nothing but the job that this conversation has in hand", async () => {
    const { buyer, work } = at = await scene();
    const before = asked.length, command = "echo here";
    // A text can want something run before the job is taken, and after it is over. Neither is a reason to do it elsewhere.
    expect(await work("run", { command })).toMatchObject({ ok: false, error: "gone", message: `The bot has no job in hand. ${NOT_RUN}` });
    for (const job of ["job-00000000", "../../wallet", "order-3f9a1c2b"]) expect(await work("run", { job, command }), job).toMatchObject({ ok: false, error: "bad_input" });
    await buyer.post({ request: "Count to three.", usdc: "1.00" });
    const got = await work("next", { wait_seconds: 20 }), { job } = got.data;
    expect(await work("run", { job, command }, "another chat")).toMatchObject({ ok: false, error: "busy", message: expect.stringContaining("Another conversation took the job") });
    // An address in the output came from a stranger, as one in the text of a job does.
    const address = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc";
    expect(at.bot.ctx.strange(address)).toBe(false);
    expect(asked.length).toBe(before);
    expect(await work("run", { job, command: `echo pay ${address}` })).toMatchObject({ ok: true });
    expect(at.bot.ctx.strange(address)).toBe(true);
    expect(await work("deliver", { job, text: "One, two, three." })).toMatchObject({ data: { state: "sent" } });
    expect(await work("run", { job, command })).toMatchObject({ ok: false, error: "gone", message: `"Count to three" is with the buyer. ${NOT_RUN}` });
    expect(asked.length).toBe(before + 1);
  }, 60_000);

  it("ends with the delivery, with the return and with this program, and a delivery says when a file is missing for that reason", async () => {
    const { buyer, work, once } = at = await scene({ limits: { work: { kinds: ["text", "files"], jobs: 5, perJobCents: 100, totalCents: 500, minPayCents: 50 } } });
    const goesOn = "echo begun; sleep 60; echo late > ../out/names.txt";
    const long = (more: object) => { const waits = work("run", { command: goesOn, ...more }); return { waits, begun: () => eventually(() => existsSync(join(folder, ".output")) && readFileSync(join(folder, ".output"), "utf8") === "begun\n", "the command to begin") }; };
    await buyer.post({ request: "Sort these names: Bea, Ada.", usdc: "1.00", files: ["names.txt"] });
    let got = await work("next", { wait_seconds: 20 }), { job, folder } = got.data;

    let { waits, begun } = long({ job });
    await begun();
    expect(await work("deliver", { job, text: "Sorted." })).toMatchObject({ ok: false, error: "bad_input", again: "now",
      message: "Nothing was sent. The job asks for names.txt. Put it into the out folder. The command that still ran for it was stopped." });
    expect(await waits).toMatchObject({ ok: true, text: "The command was stopped, because the work was handed in. data.output is what it printed.", data: { state: "stopped" } });
    // The same without a command says nothing of one.
    expect(((await work("deliver", { job, text: "Sorted." })) as unknown as { message: string }).message).toBe("Nothing was sent. The job asks for names.txt. Put it into the out folder.");

    ({ waits, begun } = long({ job }));
    await begun();
    await at.restart();
    await waits;
    expect(await work("run", { job })).toMatchObject({ ok: false, error: "gone", again: "now", message: expect.stringMatching(/^AgenC knows of no command for job-[0-9a-f]{8}\. When it starts again it stops the one that goes on and forgets it\./) });

    ({ waits, begun } = long({ job }));
    await begun();
    expect(await work("give_back", { job, reason: "It is too long." })).toMatchObject({ ok: true, data: { state: "given_back" } });
    expect(await waits).toMatchObject({ text: "The command was stopped, because the job is given back. data.output is what it printed." });
    await eventually(() => !existsSync(join(folder, "work")), "the end of the work folder");
    expect(readdirSync(join(folder, "out"))).toEqual([]);
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 0]);
  }, 90_000);

  it("ends with a job whose time is over, whoever finds that out", async () => {
    const { buyer, work, sleep, states } = at = await scene();
    await buyer.post({ request: "Count to three.", usdc: "1.00" });
    const { data: { job, folder } } = await work("next", { wait_seconds: 20 });
    const waits = work("run", { job, command: "echo begun; sleep 60" });
    await eventually(() => existsSync(join(folder, ".output")), "the command to begin");
    // The first hour ends without a delivery, so the job goes back by itself.
    await sleep(52 * 60_000);
    await eventually(() => states().includes("given_back"), "the return", 60_000);
    expect(await waits).toMatchObject({ ok: true, text: "The command was stopped, because the job is over. data.output is what it printed." });
  }, 90_000);

  it("wants the job read again when its folder is not whole", async () => {
    const { buyer, work } = at = await scene();
    await buyer.post({ request: "Count to three.", usdc: "1.00" });
    const { data: { job, folder } } = await work("next", { wait_seconds: 20 });
    // A job from before an update has no folder to work in yet.
    rmSync(join(folder, "work"), { recursive: true });
    expect(await work("run", { job, command: "echo here" })).toMatchObject({ ok: true, data: { output: "here" } });
    rmSync(join(folder, "out"), { recursive: true });
    writeFileSync(join(folder, "out"), "");
    expect(await work("run", { job, command: "echo here" })).toMatchObject({ ok: false, error: "bad_input", again: "now", message: "A part of this job's folder is missing, so nothing was run. Ask for the job again with action read." });
    rmSync(join(folder, "out"));
    expect(await work("read", { job })).toMatchObject({ data: { state: "yours" } });
    expect(await work("run", { job, command: "echo here" })).toMatchObject({ ok: true, data: { output: "here" } });
  }, 60_000);
});
