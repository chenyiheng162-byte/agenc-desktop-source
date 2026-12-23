import { describe, expect, it } from "vitest";
import { jobTitle } from "./jobTitle.js";
import { plainName, shownWords, spelledInJson, wordsForAgent } from "./strangersWords.js";

/** A text spelled in the invisible letters of plane 14. */
const unseen = (text: string): string => [...text].map(char => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join("");
const at = (...codes: number[]): string => String.fromCodePoint(...codes);
/** Nothing here may be left out, marked or changed. */
const KEPT = [
  "Plain words, 1.00 USDC (5%) “quoted” … https://example.org/a?b=c#d\n\ttabbed\r\nnext line",
  "👩‍🍳 cook, ❤️‍🔥 love, 🏳️‍🌈 flag, 1️⃣ first, ☎️ call, 👍🏽",
  `Scotland ${at(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f)} wins`,
  "می\u{200c}خواهم یک شعر", "क्\u{200d}ष और क्\u{200c}ष", "ភាសាខ្មែរ ภาษาไทยก็ดี Tiếng Việt ệ̣",
  `${at(0x845b, 0xe0100)}城市`, `שלום ${at(0x2067)}(1.00 USDC)${at(0x2069)} עולם${at(0x200f)}.`, "Auf\u{200c}lage",
];

describe("words another person wrote", () => {
  it("keep everything a language or a picture sign needs", () => {
    for (const text of KEPT) {
      expect(shownWords(text)).toBe(text);
      expect(wordsForAgent(text)).toEqual({ words: text, hidden: 0 });
    }
    expect(plainName("👩‍🍳  Chef\n(Paris)")).toBe("👩‍🍳 Chef (Paris)");
  });

  it("say on screen where something was hidden", () => {
    const secret = unseen("words that are not seen.");
    expect(shownWords(`Write a haiku.${secret} Thanks.`)).toBe("Write a haiku.[24 hidden characters] Thanks.");
    expect(shownWords(`Pay ${at(0x202e)}00.1${at(0x202c)} USDC`)).toBe("Pay [1 hidden character]00.1[1 hidden character] USDC");
    expect(shownWords(`a${at(0xfe00, 0xfe05, 0xfe0a)}b${at(0x200b).repeat(9)}c${at(7)}`)).toBe("a[3 hidden characters]b[9 hidden characters]c[1 hidden character]");
    // Harmless marks of a copied text stay as they were delivered.
    const copied = `${at(0xfeff)}soft${at(0xad)}hyphen zero${at(0x200b)}width`;
    expect(shownWords(copied)).toBe(copied);
    // A part of a text is read with the letters of the whole.
    expect(shownWords(`1${at(0x200f)}2`)).toBe("1[1 hidden character]2");
    expect(shownWords(`1${at(0x200f)}2`, `שלום 1${at(0x200f)}2`)).toBe(`1${at(0x200f)}2`);
  });

  it("say how long an empty stretch is instead of moving the rest out of sight", () => {
    const blank = String.fromCodePoint(0x2800), filler = String.fromCodePoint(0x3164);
    expect(shownWords(`Write a haiku.${"\n".repeat(200)}Then one more thing.`)).toBe("Write a haiku.\n[199 empty lines]\nThen one more thing.");
    for (const line of [" \r\n", `${blank}\n`, `${filler}\n`, `  ${blank}${filler}\n`]) expect(shownWords(`a${line.repeat(40)}b`)).toBe("a\n[39 empty lines]\nb");
    expect(shownWords(`a${" ".repeat(5_000)}b`)).toBe("a [5000 empty characters] b");
    // Paragraphs, indents and tables stay as they are.
    for (const text of ["a\n\nb", `a${"\n".repeat(11)}b`, `col${" ".repeat(120)}col`, `${"\n    indented".repeat(50)}`]) expect(shownWords(text)).toBe(text);
    const long = `a${" ".repeat(299)}`.repeat(4_000) + "\n ".repeat(400_000);
    const began = performance.now();
    shownWords(long);
    expect(performance.now() - began).toBeLessThan(3_000);
  });

  it("reach an agent as a person reads them, with the number of characters left out", () => {
    expect(wordsForAgent(`Write a haiku.${unseen("not seen yet")}`)).toEqual({ words: "Write a haiku.", hidden: 12 });
    expect(wordsForAgent(`zero${at(0x200b)}width`)).toEqual({ words: "zerowidth", hidden: 0 });
  });

  it("stay the same values in JSON whose unseen characters are spelled out", () => {
    const value = { terms: [`Deliver in 2 days${unseen("x")}`, `Pay ${at(0x202e)}00.1`, ...KEPT], at: 5 };
    const json = spelledInJson(JSON.stringify(value));
    expect(JSON.parse(json)).toEqual(value);
    expect(json).toContain("2 days\\udb40\\udc78");
    expect(json).toContain("Pay \\u202e00.1");
    expect(json).toContain("👩‍🍳 cook");
  });

  it("stand in one line as a name and turn nothing beside it", () => {
    expect(plainName(`Haiku${at(0x202e)} Writer${unseen("x")}`)).toBe("Haiku Writer");
    expect(plainName(`Lo${at(0x200b)}go${at(0xad)} ide${at(0x2060)}as${at(0x2067)}`)).toBe("Logo ideas");
    expect(jobTitle(`Haiku${unseen("hidden")}${at(0x61c)} about rain`)).toBe("Haiku about rain");
    expect(jobTitle(unseen("only hidden"))).toBe("Untitled job");
  });

  it("cannot be piled over the lines around them", () => {
    const pile = `a${"\u{301}".repeat(400)}`;
    for (const text of [shownWords(pile), plainName(pile), wordsForAgent(pile).words]) expect([...text].length).toBeLessThanOrEqual(9);
    expect([...shownWords(`a${"\u{301}\u{200d}".repeat(400)}`)].length).toBeLessThanOrEqual(17);
  });

  it("are read once, whatever they hold", () => {
    for (const text of [`a${at(0x202e)}`.repeat(200_000), at(0xfe00, 0x200d).repeat(200_000), `a${"́".repeat(9)}`.repeat(60_000), unseen("x".repeat(200_000))]) {
      const began = performance.now();
      const shown = shownWords(text);
      plainName(text);
      wordsForAgent(text);
      expect(performance.now() - began).toBeLessThan(3_000);
      expect(shown.match(/hidden character/g)?.length ?? 0).toBeLessThanOrEqual(50);
    }
  }, 30_000);
});
