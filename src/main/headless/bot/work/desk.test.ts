import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shortId } from "../ids.js";
import { NOT_OUTSIDE, OTHERS_WORDS, RUN_ONLY_THERE } from "../words.js";
import { Desk, type DeskJob } from "./desk.js";
import { sha256 } from "./result.js";

const TASK = "A".repeat(43);
const JOB = shortId("job", TASK);
const entry = (over: Partial<DeskJob> = {}): DeskJob => ({ task: TASK, round: 0, title: "Sum up a queue", text: "Sum up these numbers.\nIn one line.",
  checks: ["Under 20 words"], files: ["report.csv"], deliverBy: 1_800_000_000, ...over });
const result = (text: string, files: Record<string, string> = {}) => ({ text, files: Object.entries(files).map(([name, body]) => {
  const bytes = Buffer.from(body); return { name, bytes, sha256: sha256(bytes) }; }) });

let root: string;
let desk: Desk;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "desk-")); desk = new Desk(join(root, "jobs")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("the desk", () => {
  it("lays a job out in a private folder of its own, the buyer's words after the fixed sentence", () => {
    const folder = desk.open(entry());
    expect(folder).toBe(join(root, "jobs", JOB));
    expect(JOB).toMatch(/^job-[0-9a-f]{8}$/);
    for (const dir of [join(root, "jobs"), folder, join(folder, "in"), join(folder, "out"), join(folder, "work")]) expect(statSync(dir).mode & 0o777, dir).toBe(0o700);
    expect(statSync(join(folder, "JOB.md")).mode & 0o777).toBe(0o600);
    const text = readFileSync(join(folder, "JOB.md"), "utf8");
    expect(text.indexOf(OTHERS_WORDS)).toBeLessThan(text.indexOf("# Sum up a queue"));
    expect(text.indexOf(OTHERS_WORDS)).toBeLessThan(text.indexOf("Sum up these numbers."));
    expect(text).toContain("The buyer wants these files: report.csv");
    expect(text).toContain("Be done by Jan 15, 08:00 UTC.");
    expect(text).toContain("- Under 20 words");
    // Where its code runs, and what is not done at all, is said before anything the buyer wrote, and before the word that they wrote it.
    for (const rule of [RUN_ONLY_THERE, NOT_OUTSIDE, "This folder is /job there. A command starts in /job/work, and files for the buyer go into /job/out."]) {
      expect(text.indexOf(rule), rule).toBeGreaterThan(0);
      expect(text.indexOf(rule), rule).toBeLessThan(text.indexOf(OTHERS_WORDS));
    }
    expect(readdirSync(folder).sort()).toEqual(["JOB.md", "in", "out", "work"]);
  });

  it("keeps the bot's files for a later round and puts the wanted changes first", () => {
    const folder = desk.open(entry());
    writeFileSync(join(folder, "out", "report.csv"), "a,b\n1,2\n");
    desk.open(entry({ round: 1, note: "Add a header." }));
    const text = readFileSync(join(folder, "JOB.md"), "utf8");
    expect(text.indexOf("Add a header.")).toBeLessThan(text.indexOf("Sum up these numbers."));
    expect(readFileSync(join(folder, "out", "report.csv"), "utf8")).toBe("a,b\n1,2\n");
  });

  it("makes no folder through a link and none for a made-up name", () => {
    mkdirSync(join(root, "jobs"), { recursive: true });
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "jobs", JOB));
    expect(() => desk.open(entry())).toThrow("not a folder");
    expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
    for (const name of ["..", "job-1", "../wallet", "job-0123456789/../.."]) expect(() => desk.folder(name)).toThrow("Not a job");
  });

  it("hands over exactly what was checked, for that round only, and nothing once it is cleared", () => {
    desk.open(entry());
    expect(desk.handed(JOB, 0)).toBeNull();
    desk.handIn(JOB, 0, result("Done.", { "report.csv": "a,b\n1,2\n" }));
    expect(desk.handed(JOB, 0)).toEqual(result("Done.", { "report.csv": "a,b\n1,2\n" }));
    // The buyer asked for changes: the first delivery must not go out again as the second.
    expect(desk.handed(JOB, 1)).toBeNull();
    desk.handIn(JOB, 1, result("Done again."));
    expect(desk.handed(JOB, 1)).toEqual(result("Done again."));
    desk.clear(JOB);
    expect(desk.handed(JOB, 1)).toBeNull();
  });

  it("takes a damaged or changed hand-over for none", () => {
    const folder = desk.open(entry());
    const file = join(folder, "delivery.json");
    desk.handIn(JOB, 0, result("Done.", { "report.csv": "a,b\n1,2\n" }));
    const saved = readFileSync(file, "utf8");
    for (const other of [saved.slice(0, -10), saved.replace(Buffer.from("a,b\n1,2\n").toString("base64"), Buffer.from("a,b\n9,9\n").toString("base64")),
      saved.replace("report.csv", "../run.sh"), "null", "{}"]) {
      writeFileSync(file, other);
      expect(desk.handed(JOB, 0), other.slice(0, 40)).toBeNull();
    }
    rmSync(file);
    writeFileSync(join(root, "outside.json"), saved);
    symlinkSync(join(root, "outside.json"), file);
    expect(desk.handed(JOB, 0)).toBeNull();
  });

  it("removes the folders of jobs that ended two weeks ago and leaves everything else", async () => {
    const day = 86_400_000;
    desk.open(entry());
    desk.open(entry({ task: "B".repeat(43) }));
    mkdirSync(join(root, "jobs", "mine"));
    const ended = new Map([[JOB, 0], [shortId("job", "B".repeat(43)), 10 * day], ["mine", 0]]);
    await desk.tidy(ended, 15 * day);
    expect(readdirSync(join(root, "jobs")).sort()).toEqual([shortId("job", "B".repeat(43)), "mine"].sort());
  });
});

it("reads nothing for a buyer when a part of the way to it is a link", () => {
  const folder = desk.open(entry({ files: [] }));
  mkdirSync(join(root, "elsewhere", "out"), { recursive: true });
  writeFileSync(join(root, "elsewhere", "out", "notes.txt"), "not of this job");
  rmSync(folder, { recursive: true });
  symlinkSync(join(root, "elsewhere"), folder);
  const { result, problems } = desk.check(JOB, { text: "Done.", files: ["notes.txt"] }, { checks: [] });
  expect(result).toBeNull();
  expect(problems).toEqual(["The folder of this job is not a folder any more. Ask for the job again with action read."]);
});
