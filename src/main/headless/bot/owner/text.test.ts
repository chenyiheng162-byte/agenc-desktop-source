import { describe, expect, it } from "vitest";
import { fold, letters, paragraphs, shortAddress, span, unshown } from "./text.js";

describe("words on the screen", () => {
  it("makes everybody's text printable English letters", () => {
    expect(letters("Café “naïve” – 5€")).toBe('Cafe "naive" - 5EUR');
    expect(letters("a\x1b[2J\x1b[1;1Hb\x07c\nd")).toMatch(/^[ -~]*$/);
    expect(letters("a\x1b[2Jb")).toBe("ab");
    // A letter that looks like another one is not shown as that one.
    expect(letters("pаy")).toBe("p?y");
    expect(letters("‮abc​")).toBe("abc");
    expect(letters("x".repeat(50), 20)).toHaveLength(20);
  });
  it("knows whether a question mark stands for another sign", () => {
    for (const text of ["Café “naïve” – 5€", "Why?", "One\nTwo\tThree", ""]) expect(unshown(text), text).toBe(false);
    for (const text of ["pаy", "日本", "Tea 🍵"]) expect(unshown(text), text).toBe(true);
  });
  it("keeps the paragraphs of a brief, whole", () => {
    expect(paragraphs("One\r\nTwo\n\nThree")).toEqual(["One", "Two", "", "Three"]);
    const long = "word ".repeat(80_000) + "end";
    expect(paragraphs(long)).toEqual([long]);
  });
  it("folds at spaces and never drops a letter", () => {
    const text = "one two three four five six seven supercalifragilisticexpialidocious end";
    for (const width of [12, 20, 33]) {
      const lines = fold(text, width);
      expect(lines.every((line) => line.length <= width)).toBe(true);
      expect(lines.join("").replace(/ /g, "")).toBe(text.replace(/ /g, ""));
    }
    expect(fold("Label   a value that goes on", 18, 8)).toEqual(["Label   a value", "        that goes", "        on"]);
    expect(fold("", 10)).toEqual([""]);
  });
  it("says spans the way a person does", () => {
    expect([0, 1_000, 61_000, 3_600_000, 3_660_000, 90_000_000].map(span))
      .toEqual(["0 seconds", "1 second", "1 minute 1 second", "1 hour", "1 hour 1 minute", "1 day 1 hour"]);
  });
  it("shortens an address from the middle", () => {
    expect(shortAddress("US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx")).toBe("US517G...KCELFx");
  });
});
