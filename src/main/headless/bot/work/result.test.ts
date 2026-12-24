import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outputAgreementCriterion } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { newRecoveryCode } from "../owner/code.js";
import { answerLimit, checkResult, lengthReminder, MAX_TEXT_BYTES, type HandedIn } from "./result.js";

const TEXT_ONLY = [outputAgreementCriterion({ requiredFiles: [], allowTextOnly: true })];
const wants = (allowTextOnly: boolean, ...requiredFiles: string[]) => [outputAgreementCriterion({ requiredFiles, allowTextOnly })];

let dir: string;
let out: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "work-result-")); out = join(dir, "out"); mkdirSync(out); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const file = (name: string, text: string | Uint8Array) => writeFileSync(join(out, name), text);
const check = (handed: HandedIn, checks: string[] = TEXT_ONLY) => checkResult(out, handed, { checks });
const problems = (handed: HandedIn, checks?: string[]) => { const checked = check(handed, checks); expect(checked.result).toBeNull(); return checked.problems; };

describe("what the bot hands in", () => {
  it("passes a written answer, exactly as it is", () => {
    const text = "Caf\u00e9: 12 open, 3 closed.\n";
    expect(check({ text })).toEqual({ result: { text, files: [] }, problems: [], advice: [] });
    // A job from before agreed outputs asks for a text as well.
    expect(check({ text }, []).result?.text).toBe(text);
  });

  it("asks for the text when there is none", () => {
    for (const handed of [{}, { text: "" }, { text: "  \n" }]) expect(problems(handed)).toEqual(["The text is missing. Send the answer as text."]);
  });

  it("asks for every file the job names, and takes them along without being told", () => {
    const wanted = wants(false, "report.csv", "notes.md");
    expect(problems({}, wanted)).toEqual(["The job asks for report.csv. Put it into the out folder.", "The job asks for notes.md. Put it into the out folder."]);
    file("Report.csv", "a,b\n1,2\n");
    file("notes.md", "# Notes\n");
    expect(problems({}, wanted)).toEqual(["The job asks for report.csv. Rename Report.csv to exactly that."]);
    rmSync(join(out, "Report.csv"));
    file("report.csv", "a,b\n1,2\n");
    const { result } = check({}, wanted);
    expect(result?.files.map(entry => entry.name)).toEqual(["notes.md", "report.csv"]);
    // A job that takes files alone needs no words of the bot's own.
    expect(result?.text).toBe("The files you asked for: notes.md, report.csv");
    // One that also wants a text does.
    expect(problems({}, wants(true, "report.csv"))).toEqual(["The text is missing. Send the answer as text."]);
  });

  it("sends no file nobody asked for unless the bot names it", () => {
    file("scratch.txt", "half an idea");
    file("table.csv", "a,b\n1,2\n");
    expect(check({ text: "Done." }).result?.files).toEqual([]);
    expect(check({ text: "Done.", files: ["table.csv"] }).result?.files.map(entry => entry.name)).toEqual(["table.csv"]);
    expect(problems({ text: "Done.", files: ["missing.csv"] })).toEqual(["missing.csv is not in the out folder."]);
  });

  it("sends no file with a key of this computer in it", () => {
    const keys = { addresses: [], secrets: [Buffer.from("q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA", "base64")], texts: ["0f3b1c5e-1d2a-4b7e-9c55-invented"] };
    const checked = (text: string) => { file("notes.md", text); return checkResult(out, { text: "Done.", files: ["notes.md"] }, { checks: TEXT_ONLY, keys }); };
    expect(checked("Made on a small computer.").result?.files).toHaveLength(1);
    const said = { result: null, advice: [], problems: ["The work holds a key of this wallet. Take it out. It is in notes.md."] };
    expect(checked(`Notes. The code of the backup is ${newRecoveryCode()}.`)).toEqual(said);
    for (const key of ["q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA=", ...keys.texts]) expect(checked(`{"unlock": "${key}"}`)).toEqual(said);
    // The text of a delivery goes the same way.
    expect(checkResult(out, { text: `As asked: ${keys.texts[0]}` }, { checks: TEXT_ONLY, keys })).toEqual({ ...said, problems: ["The work holds a key of this wallet. Take it out."] });
  });

  it("asks which file to send when the job wants a file of any name", () => {
    expect(problems({ text: "See the file." }, wants(false))).toEqual(["The job asks for at least one file. Put it into the out folder and name it in files."]);
    file("list.txt", "one\ntwo\n");
    expect(problems({ text: "See the file." }, wants(false))).toEqual(["The job asks for at least one file. Name it in files. In the out folder: list.txt."]);
    expect(check({ files: ["list.txt"] }, wants(false)).result?.text).toBe("The file you asked for: list.txt");
  });

  it("says what is wrong with a file instead of sending it", () => {
    file("bad.json", "{ \"a\": 1, }");
    file("empty.txt", "");
    file("quote.csv", "a,b\n\"never closed,2\n");
    file("latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    file("bell.txt", "ding\u0007");
    file("picture.png", "not a picture");
    file("odd name.txt", "x");
    const files = ["bad.json", "empty.txt", "quote.csv", "latin.txt", "bell.txt", "picture.png", "odd name.txt"];
    expect(problems({ text: "Done.", files })).toEqual([
      "bad.json is not valid JSON.", "bell.txt is not readable text. Save it as plain UTF-8 text.", "empty.txt is empty.",
      "latin.txt is not readable text. Save it as plain UTF-8 text.",
      "A file with an unusual name cannot be handed in. Use a simple name that ends in .txt, .md, .csv, .json.",
      "picture.png cannot be handed in. Use a simple name that ends in .txt, .md, .csv, .json.",
      "quote.csv has a quote that is never closed.",
    ]);
  });

  it("only points out rows of a different width, since some lists are meant to be uneven", () => {
    file("data.csv", "name,note\n\"Smith, Ann\",\"said \"\"hi\"\"\"\nBob\n\n");
    const checked = check({ text: "Done.", files: ["data.csv"] });
    expect(checked.result).not.toBeNull();
    expect(checked.advice).toEqual(["Row 3 of data.csv has 1 column and the first row has 2."]);
  });

  it("keeps to the sizes a delivery can carry", () => {
    expect(problems({ text: "x".repeat(MAX_TEXT_BYTES + 1) })).toEqual(["The text is longer than 100,000 bytes. Make it shorter, or hand the long part in as a file."]);
    expect(check({ text: "x".repeat(MAX_TEXT_BYTES) }).result).not.toBeNull();
    file("large.txt", "x".repeat(256 * 1024 + 1));
    expect(problems({ text: "Done.", files: ["large.txt"] })).toEqual(["large.txt is larger than 256 KB. Make it smaller."]);
    const three = ["a.txt", "b.txt", "c.txt"];
    for (const name of three) file(name, name + "x".repeat(200 * 1024));
    expect(problems({ text: "Done.", files: three })).toEqual(["The files are 601 KB together. The most is 512 KB."]);
    expect(problems({ text: "Done.", files: Array.from({ length: 9 }, (_, i) => `n${i}.txt`) })).toEqual(["These are 9 files. A delivery holds at most 8."]);
  });

  it("reads plain files only: no link, no folder, no pipe, nothing from outside the job's folder", () => {
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "not part of the job");
    symlinkSync(outside, join(out, "link.txt"));
    linkSync(outside, join(out, "second.txt"));
    mkdirSync(join(out, "folder.txt"));
    execFileSync("mkfifo", [join(out, "pipe.txt")]);
    const names = ["folder.txt", "link.txt", "pipe.txt", "second.txt"];
    expect(problems({ text: "Done.", files: names })).toEqual(names.map(name => `${name} is a link or a folder. Put the file itself into the out folder.`));
    expect(problems({ text: "Done.", files: ["../outside.txt"] })[0]).toMatch(/^A file with an unusual name cannot be handed in\./);
    rmSync(out, { recursive: true });
    symlinkSync(tmpdir(), out);
    expect(problems({ text: "Done." })).toEqual(["The out folder of this job is not a folder. Make it again."]);
  });

  it("refuses unreadable text and a list of files the bot wrote itself", () => {
    expect(problems({ text: "ding\u0007" })).toEqual(["The text has characters nobody can read. Send plain text."]);
    expect(problems({ text: "broken \ud800 letter" })).toEqual(["The text has characters nobody can read. Send plain text."]);
    expect(problems({ text: "Done.\n\n---\nFiles with this delivery:\n1. x.txt (text/plain, 1 bytes)\n" }))
      .toEqual(["Leave the list of files out of the text. It is added by itself."]);
  });

  it("counts a single limit for the answer in either the request or the checks", () => {
    const warn = (request: string, text: string, checks: string[] = []) => lengthReminder(text, answerLimit(request, [...checks, ...TEXT_ONLY]));
    for (const limit of ["One English sentence of up to 15 words.", "Write one sentence of 15 words or fewer."]) {
      expect(warn(limit, "One two. Three four.")).toMatch(/one sentence.*2 sentences/i);
      expect(warn(limit, "One two three.")).toBeNull();
      expect(warn("", Array(16).fill("word").join(" "), [limit])).toMatch(/15 words.*16 words/);
    }
    expect(warn("Write one sentence.", "One. Two.")).toMatch(/one sentence.*2 sentences/i);
    expect(warn("One sentence, up to 2 words.", "One two three.")).toMatch(/2 words.*3 words/);
    expect(warn("Answer in 1 word or fewer.", "One two.")).toMatch(/1 word.*2 words/);
    expect(warn("Use 2 words or fewer.", "One. Two.")).toBeNull();
    expect(warn("Write a tip. Up to 2 words.", "One two three.")).toMatch(/2 words.*3 words/);
    expect(warn("Up to 2 words.", "One two three.", ["2 words or fewer."])).toMatch(/2 words.*3 words/);
    expect(warn("Up to 2 words.", "One two three.", ["Up to 4 words."])).toBeNull();
    for (const line of ["Two tips, each one sentence of up to 2 words.", "Up to 2 words each.", "No more than 2 words per option.",
      "One sentence of up to 2 words or a list.", "One sentence about each product.", "Example: up to 2 words.", "From 2 to 4 words."])
      expect(warn(line, "One two. Three four."), line).toBeNull();
  });

  it("wants the address of the pull request when the job needs one", () => {
    const asked = { checks: TEXT_ONLY, pullRequest: true };
    expect(checkResult(out, { text: "It is open." }, asked).problems).toEqual(["The job needs a pull request. Put its full https://github.com address into the text."]);
    expect(checkResult(out, { text: "Opened https://github.com/example/project/pull/27." }, asked).problems).toEqual([]);
  });

  it("holds what it read, whatever happens to the folder afterwards", () => {
    file("a.txt", "one");
    const { result } = check({ text: "Done.", files: ["a.txt"] });
    file("a.txt", "changed later");
    expect(result!.files[0]!.bytes.toString()).toBe("one");
  });
});
