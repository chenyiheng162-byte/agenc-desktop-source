import { describe, expect, it } from "vitest";
import { taskOf } from "./link.js";

const task = "k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn", other = "swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC";
const refused = (text: string) => { try { return taskOf(text); } catch (error) { return error; } };

describe("the job a person names", () => {
  it("counts a bare address alongside a link and accepts the same job twice", () => {
    const link = `https://agenc.ag/tasks/${task}`;
    expect(taskOf(`${link} (${task})`)).toBe(task);
    for (const text of [`${link} or ${other}`, `${other} or ${link}`, `[${other}](${link})`]) {
      expect(refused(text), text).toMatchObject({ error: "bad_input", message: "Name one job, not several." });
    }
  });

  it("refuses an extra path or an incomplete job reference after the address", () => {
    const link = `https://agenc.ag/tasks/${task}`;
    for (const text of [`${link}/${other}`, `${link}/details`, `${link}-extra`]) {
      expect(refused(text), text).toMatchObject({ error: "bad_input" });
    }
    expect(taskOf(`${link}/?from=chat#top`)).toBe(task);
    expect(taskOf(`Take this job: ${link}.`)).toBe(task);
  });

  it("is found by its address and by its link, the way people paste it", () => {
    for (const text of [task, ` ${task}\n`, `Take this job: ${task}, please.`, `https://agenc.ag/tasks/${task}`, `https://agenc.ag/tasks/${task}/`, `https://agenc.ag/tasks/${task}?from=chat#top`,
      `Take this job: https://agenc.ag/tasks/${task}`, `Take this job: https://agenc.ag/tasks/${task}. Thank you!`, `(https://agenc.ag/tasks/${task})`, `[the job](https://agenc.ag/tasks/${task})`, `**https://agenc.ag/tasks/${task}**`,
      `agenc.ag/tasks/${task}`, `Https://AgenC.ag/tasks/${task}`, `Do this and/or ask me: ${task}`, `https://agenc.ag/tasks/${task} https://agenc.ag/tasks/${task}/`]) expect(taskOf(text), text).toBe(task);
    // 32 bytes, also when the first ones are nothing.
    expect(taskOf("11111111111111111111111111111111")).toBe("11111111111111111111111111111111");
  });
  it("is never taken from another place, and nothing else passes as an address", () => {
    for (const text of [`https://example.com/tasks/${task}`, `https://agenc.ag.example.com/tasks/${task}`, `https://example.com/?to=https://agenc.ag/tasks/${task}`, `https://agenc.ag@example.com/tasks/${task}`,
      `https://www.agenc.ag/tasks/${task}`, `ftp://agenc.ag/tasks/${task}`, `https://agenc.ag/services/${task}`, "https://agenc.ag/tasks/", `https://agenc.ag/tasks/${task}1`, `https://agenc.ag/tasks/${task.slice(1)}0`,
      `https://agenc.ag/tasks/${task} or https://example.com/tasks/${task}`])
      expect(refused(text), text).toMatchObject({ error: "bad_input", again: "now", message: "That is not a link to a job on agenc.ag. Name it by its address, or by its link that begins with https://agenc.ag/tasks/." });
    for (const text of ["", "the first one", "job-3f9a1c2b", task + "1", "z".repeat(44)]) expect(refused(text), text).toMatchObject({ error: "bad_input", message: expect.stringMatching(/^Which job\? Name it by its address/) });
    expect(refused(`${task} or ${other}`)).toMatchObject({ error: "bad_input", message: "Name one job, not several." });
    expect(refused(`https://agenc.ag/tasks/${task} https://agenc.ag/tasks/${other}`)).toMatchObject({ message: "Name one job, not several." });
  });
});
