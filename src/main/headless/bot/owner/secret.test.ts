import { describe, expect, it } from "vitest";
import { ownerSecret, passphraseProblem, sameBytes, saltOf } from "./secret.js";

const bytes = (text: string) => Buffer.from(text, "utf8");

describe("the passphrase", () => {
  it("makes the same secret again, and another one for another wallet", async () => {
    const [one, two] = [saltOf("US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"), saltOf("cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN")];
    const secret = await ownerSecret(bytes("correct horse battery"), one);
    expect(secret).toHaveLength(32);
    expect(await ownerSecret(bytes("correct horse battery"), one)).toEqual(secret);
    expect(await ownerSecret(bytes("correct horse battery"), two)).not.toEqual(secret);
    expect(await ownerSecret(bytes("Correct horse battery"), one)).not.toEqual(secret);
    expect(() => ownerSecret(bytes("correct horse battery"), "short")).toThrow();
  });
  it("is refused in plain words when it is weak or would not open again", () => {
    expect(passphraseProblem(bytes("eleven char"))).toMatch(/too short/);
    expect(passphraseProblem(bytes("x".repeat(161)))).toMatch(/too long/);
    expect(passphraseProblem(bytes(" leading space here"))).toMatch(/space/);
    expect(passphraseProblem(bytes("trailing space here "))).toMatch(/space/);
    expect(passphraseProblem(bytes("two  spaces between"))).toMatch(/two spaces/);
    expect(passphraseProblem(bytes("aaaaaaaaaaaaaaaaaaaa"))).toMatch(/different/);
    expect(passphraseProblem(bytes("schöne lange Wörter"))).toMatch(/English/);
    expect(passphraseProblem(bytes("four plain old words"))).toBeNull();
  });
  it("compares without caring for the length", () => {
    expect(sameBytes(bytes("abc"), bytes("abc"))).toBe(true);
    expect(sameBytes(bytes("abc"), bytes("abcd"))).toBe(false);
  });
});
