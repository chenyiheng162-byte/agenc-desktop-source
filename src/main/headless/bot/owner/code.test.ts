import { describe, expect, it } from "vitest";
import { newRecoveryCode, readRecoveryCode } from "./code.js";

describe("the recovery code", () => {
  it("has 130 random bits in seven groups, without letters that look alike", () => {
    const codes = Array.from({ length: 200 }, newRecoveryCode);
    for (const code of codes) expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(new Set(codes).size).toBe(200);
    // Every letter turns up: nothing is squeezed out of the randomness.
    expect(new Set(codes.join("").replace(/-/g, "")).size).toBe(32);
  });
  it("is read however a person writes it", () => {
    const code = newRecoveryCode();
    for (const typed of [code, code.toLowerCase(), code.replace(/-/g, " "), code.replace(/-/g, ""), ` ${code.replace(/0/g, "O").replace(/1/g, "l")} `])
      expect(readRecoveryCode(typed)).toEqual({ code });
  });
  it("finds a slip of the pen", () => {
    const code = newRecoveryCode();
    let missed = 0;
    for (let at = 0; at < code.length; at += 1) {
      if (code[at] === "-") continue;
      const wrong = code.slice(0, at) + (code[at] === "7" ? "8" : "7") + code.slice(at + 1);
      if ("code" in readRecoveryCode(wrong)) missed += 1;
    }
    // Two check letters let one slip in about a thousand through.
    expect(missed).toBeLessThanOrEqual(1);
  });
  it("says what is wrong in words", () => {
    const code = newRecoveryCode();
    expect(readRecoveryCode(code.slice(0, -1))).toEqual({ problem: expect.stringContaining("These were 27") });
    expect(readRecoveryCode(code.slice(0, 5) + "U" + code.slice(6))).toEqual({ problem: expect.stringContaining("group 2") });
    expect(readRecoveryCode("")).toHaveProperty("problem");
  });
});
