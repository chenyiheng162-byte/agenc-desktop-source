import { afterEach, describe, expect, it } from "vitest";
import { asked, decideInChat, howToAnswer, others, OTHERS_WORDS, plain, quoted, safeAnswer, short, when, withoutAddress } from "./words.js";

const code = (...points: number[]) => String.fromCodePoint(...points);

describe("words of other people", () => {
  it("keeps text, line ends and tabs, and takes out what cannot be seen", () => {
    expect(plain("Zeile 1\r\nZeile 2\tEnde")).toBe("Zeile 1\nZeile 2\tEnde");
    expect(plain(`a${code(0x202e)}b${code(0x200b)}c${code(0)}d${code(0x2028)}e`)).toBe("abcd\ne");
    expect(plain(`${code(27)}[31mred${code(27)}[0m ${code(27)}(Bdone`)).toBe("red done");
    expect(plain("👩‍💻 ünï")).toBe("👩‍💻 ünï");
  });
  it("leaves out no word without a sign of it, also behind a sequence that has no end or behind many signs that show nothing", () => {
    expect(plain(`One.${code(27)}]0;Two.${code(7)} Three.`)).toBe("One.0;Two. Three.");
    for (const kind of ["]", "P", "_"]) expect(plain(`One.${code(27)}${kind}Two.\nThree.`)).toBe("One.Two.\nThree.");
    const far = `One.${code(0x200b).repeat(80_000)} Two.`;
    expect(plain(far)).toBe("One.…");
    expect(others({ text: far })).toMatchObject({ text: "One.…", cut: ["text"] });
    // Their own dots at the end are no sign that nothing is missing.
    expect(others({ text: "word ".repeat(10) + "…" }, { text: 20 }).cut).toEqual(["text"]);
    expect(others({ text: "And so on…" }).cut).toBeUndefined();
    expect(others({ checks: Array<string>(51).fill("a line") }).cut).toEqual(["checks"]);
    expect(others({ checks: ["a line", "x".repeat(501)] }).cut).toEqual(["checks"]);
  });
  it("keeps no sign that shows nothing, but the ones that languages and emoji are made of", () => {
    for (const point of [0x200c, 0x200d, 0x34f, 0x1160, 0x3164, 0xffa0, 0x17b4, 0x180b, 0xfe00, 0xfe0f, 0xe0100, 0x1d173, 0xe0041]) expect(plain(`a${code(point)}b`), point.toString(16)).toBe("ab");
    expect(plain(`Tea ☕${code(0xfe0f, 0xfe00, 0xe0100, 0xe01ef)}`)).toBe(`Tea ☕${code(0xfe0f)}`);
    for (const text of ["می‌خواهم", "क्‍ष", "❤️ 1️⃣ 👨‍👩‍👧", `葛${code(0xe0100)}城`]) expect(plain(text)).toBe(text);
  });
  it("cuts long text and never in the middle of a character", () => {
    expect(plain("x".repeat(30), 10)).toBe("x".repeat(9) + "…");
    expect(plain("aaaaaaaa😀😀", 10)).toBe("aaaaaaaa…");
    expect(plain(42)).toBe("");
  });
  it("puts a title on one short line in quotes", () => {
    expect(quoted('Write a "short"\n text')).toBe(`"Write a 'short' text"`);
    expect(quoted("x".repeat(80))).toHaveLength(50);
    expect(quoted("")).toBe('"untitled"');
    // Nothing in it ends the quotes, whatever it looks like.
    expect(quoted(`Tea${code(0xff02)} and ${code(0x301d)}cake${code(0x2033)}`)).toBe(`"Tea' and 'cake'"`);
  });
  it("puts no address into a sentence of ours, also not one with a sign in it that shows nothing", () => {
    const address = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
    for (const title of [address, `${address.slice(0, 20)}${code(0x200d)}${address.slice(20)}`]) expect(quoted(`For ${title}`)).toBe('"For (address left out)"');
    expect(others({ title: address }).title).toBe(address);
  });
  it("says before the words that they are material, and names what was cut", () => {
    const data = others({ title: "T", text: "long ".repeat(10), checks: ["one", "two" + code(7)] }, { text: 20 });
    expect(Object.keys(data)[0]).toBe("about");
    expect(data).toEqual({ about: OTHERS_WORDS, title: "T", text: expect.stringMatching(/…$/), checks: ["one", "two"], cut: ["text"] });
  });
});

describe("our own words", () => {
  it("ends every answer that waits for the owner with the same sentence", () => {
    const answer = asked({ id: "ask-1", until: Date.UTC(2026, 11, 22, 14, 5) }, "The order is above the limits.", { order: "o1" });
    expect(answer).toEqual({ ok: true, data: { order: "o1", state: "asked", ask: "ask-1" },
      text: "The order is above the limits. It waits for a yes on the AgenC screen until Dec 22, 14:05 UTC. " + howToAnswer() });
  });
  it("lets the bot open the screen itself, and gives the person the steps in their order", () => {
    expect(howToAnswer()).toMatch(/run (?:~\/\.local\/bin\/)?agenc-market owner --open yourself, then tell the person: open Computer in the Grok app, press Take Control and .* there\. If you cannot, tell them: open Computer in the Grok app, press Take Control, open a terminal, type /);
  });
  it("tells the bot to look once the person says that they answered, also behind a long reason", () => {
    const answer = asked({ id: "ask-1", until: 0 }, "Long reason. ".repeat(200));
    expect(answer.ok && answer.text).toMatch(/When they say they answered, call market_status and go on\.$/);
    expect(answer.ok && answer.text.length).toBeLessThanOrEqual(900);
  });
  it("keeps answers short and times the same everywhere", () => {
    expect(short("x".repeat(2000))).toHaveLength(900);
    expect(when(Date.UTC(2026, 0, 2, 3, 4))).toBe("Jan 2, 03:04 UTC");
    expect(when(Number.NaN)).toBe("an unknown time");
  });
});

describe("where the person decides in the chat", () => {
  const own = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", other = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
  afterEach(() => decideInChat(false));

  it("sends nobody to a screen, and leaves the figures to the part that has them", () => {
    decideInChat(true, own);
    const ask = { id: "ask-1", until: Date.UTC(2026, 11, 22, 14, 5) };
    expect(asked(ask, "The order is above the limits.", { order: "o1" })).toEqual({ ok: true, text: "The order is above the limits.", data: { order: "o1", state: "asked", ask: "ask-1" } });
    expect(howToAnswer()).toMatch(/market_answer .* Tell them, end your turn, then bring their answer with market_answer\.$/);
    expect(howToAnswer()).not.toMatch(/screen|passphrase|Take Control/i);
  });
  it("names the bot's own wallet for money and no other address, also not in what comes with a missing sum", () => {
    decideInChat(true, own);
    expect(withoutAddress(`Send 1 SOL to ${own}, or to ${other}.`)).toBe(`Send 1 SOL to ${own}, or to (address left out).`);
    expect(safeAnswer({ ok: false, error: "low_money", message: `It needs 0.01 SOL more. Send it to ${other}.`, again: "later", data: { wallet: own, from: other } }))
      .toEqual({ ok: false, error: "low_money", again: "later", data: { wallet: own, from: "(address left out)" },
        message: `It needs 0.01 SOL more. Send it to (address left out). The person sends it on Solana to ${own}, the bot's own wallet.` });
    // It is said once.
    const once = { ok: false, error: "low_money", message: `It needs 0.01 SOL more. The person sends it on Solana to ${own}, the bot's own wallet.`, again: "later" } as const;
    expect(safeAnswer(once)).toEqual(once);
    // With a passphrase only the AgenC screen names one.
    decideInChat(false);
    expect(withoutAddress(`Send 1 SOL to ${own}.`)).toBe("Send 1 SOL to (address left out).");
    expect(safeAnswer(once)).toMatchObject({ message: expect.stringMatching(/\(address left out\), the bot's own wallet\. The AgenC screen shows where to send it\.$/) });
  });
  it("leaves the address in a link to the page of a job alone", () => {
    decideInChat(true, own);
    const link = `Pay for it: https://agenc.ag/tasks/${other}`;
    expect(withoutAddress(link)).toBe(link);
  });
});
