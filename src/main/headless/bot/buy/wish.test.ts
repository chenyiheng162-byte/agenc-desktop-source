/** A wish is made ready for a stranger who reads nothing but this text. Every problem is named at once, while the person is still in the chat. */
import { describe, expect, it } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { checkHire, checkPost, parseAmount, published, titleOf, type PostInput } from "./wish.js";

const POST: PostInput = { title: "Ten names for a cat", request: "Send ten names for a grey cat, one per line.", deliver: "Ten lines of text.", reward_usdc: "2.00", days: 2 };
const problems = (input: PostInput) => { const checked = checkPost(input); return checked.ok ? [] : checked.problems; };
const notes = (input: PostInput) => { const checked = checkPost(input); return checked.ok ? checked.notes : []; };
const service = (more: object = {}): ServiceView => ({ listing: "L", name: "Three names", details: "ready", specHashHex: "ab", state: "active", deliverySecs: 3_600, inputs: ["Topic", "Mood"], outputs: [],
  price: { mint: null, decimals: 9, units: "20000000", lamports: "20000000", usdCents: 200 }, ...more }) as unknown as ServiceView;
const USDC = { mint: USDC_MINT, decimals: 6, units: "2000000", lamports: "2000000", usdCents: null };

describe("a job to post", () => {
  it("is one text with title, request and what to hand in, with exact amounts and times", () => {
    expect(checkPost(POST)).toEqual({ ok: true, notes: [], wish: { kind: "post", title: "Ten names for a cat", price: { asset: "USDC", units: "2000000" }, deliverSecs: 172_800, reviewSecs: 86_400,
      checks: [], files: [], brief: "Ten names for a cat\n\nSend ten names for a grey cat, one per line.\n\nWhat to deliver: Ten lines of text." } });
  });

  it("names everything that is missing at once", () => {
    expect(problems({})).toEqual(["Say in a few sentences what is wanted. Whoever takes the job reads only this text.", "Say what the job pays, in USDC or in SOL."]);
    expect(problems({ ...POST, reward_sol: 1 })).toEqual(["Say what the job pays in one currency only."]);
    expect(problems({ ...POST, title: "Names. Now" })).toEqual(["Make the title one short line without a full stop inside."]);
    expect(problems({ ...POST, title: "x".repeat(61) })).toEqual(["Keep the title to 60 characters."]);
    expect(problems({ ...POST, request: `Write ten good names. ${"x".repeat(4_000)}` })[0]).toMatch(/^Shorten the text to 4,000 characters\. It has 4,\d{3}\.$/);
    expect(problems({ ...POST, deliver_hours: 5 })).toEqual(["Give the time to deliver in days or in hours, not both."]);
    expect(problems({ ...POST, days: 40 })).toEqual(["The time to deliver must be from 1 to 720 hours."]);
    expect(problems({ ...POST, review_hours: 200 })).toEqual(["The time to look at the delivery must be from 1 to 168 hours."]);
  });

  it.each(["0.99", "0"])("pays no less than the marketplace takes: %s USDC", amount => {
    expect(problems({ ...POST, reward_usdc: amount })).toEqual(["The least a job can pay is 1.00 USDC."]);
  });
  it("pays no less than 0.01 SOL", () => {
    expect(problems({ ...POST, reward_usdc: undefined, reward_sol: "0.009" })).toEqual(["The least a job can pay is 0.01 SOL."]);
  });

  it.each(["1,5", "1e3", "-1", "abc", "1.0000001", ""])("takes no amount that is not plainly one: %j", amount => {
    expect(problems({ ...POST, reward_usdc: amount })).toEqual(["Write the amount as a plain number, for example 5 or 2.50."]);
  });
  it("reads an amount without rounding", () => {
    expect([parseAmount("2.5", "USDC"), parseAmount(5, "USDC"), parseAmount("0.000000001", "SOL"), parseAmount("0.0000000001", "SOL")])
      .toEqual([{ asset: "USDC", units: "2500000" }, { asset: "USDC", units: "5000000" }, { asset: "SOL", units: "1" }, null]);
  });

  it("asks for no file that nobody could be paid for from here", () => {
    expect(problems({ ...POST, files: ["song.mp3", "names.csv"] })[0]).toMatch(/^"song\.mp3" cannot be a required file\. These kinds work: /);
    expect(problems({ ...POST, files: ["a.csv", "A.csv"] })).toEqual(["Give each file a name of its own."]);
    expect(problems({ ...POST, files: ["names.csv", "notes.md"] })).toEqual([]);
    expect(notes({ ...POST, files: ["cat.png"] })).toEqual(["Few workers can hand in pictures, PDF or ZIP files. If text is enough, leave the file out."]);
  });

  it("points at what others cannot see or should not read, and refuses nothing for it", () => {
    expect(notes({ ...POST, request: "Shorten the text attached. It is in /home/me/text.md, ask me@example.org about it." })).toEqual([
      "The text names a file on a computer. Others cannot open it. Put what they need into the text.",
      "The text points to something others do not see. They read only this text.",
      "The text has an email address. Anyone can read it."]);
    expect(notes({ ...POST, review_hours: 2 })).toEqual(["There are only 2 hours to look at the delivery. After that it is paid by itself."]);
    expect(notes({ ...POST, days: undefined, deliver: undefined })).toEqual(["No time to deliver was given, so whoever takes it has 7 days.", "The text does not say apart what to hand in. Workers do better when it does."]);
  });

  it("shows the text as the marketplace publishes it", () => {
    expect(published("½ m²\r\n\r\n\r\n\r\nend ")).toBe("1⁄2 m2\n\nend");
    expect(titleOf("Write a haiku. It should rhyme.")).toBe("Write a haiku");
  });
});

describe("a service to hire", () => {
  const fields = { topic: "A lighthouse", "MOOD ": "calm" };
  it("gets an answer to everything the provider asks for", () => {
    const checked = checkHire({ request: "For a postcard.", fields }, service());
    expect(checked).toMatchObject({ ok: true, notes: [], wish: { kind: "hire", title: "Three names", price: { asset: "SOL", units: "20000000" }, brief: "For a postcard.\n\nTopic: A lighthouse\nMood: calm", service: "L", specHash: "ab" } });
    expect(checkHire({ fields: { Topic: "A lighthouse" } }, service())).toEqual({ ok: false, missing: ["Mood"], problems: ["The provider asks for one more thing. Its name is in data. Ask the person, then send it in fields."] });
  });

  it("stays below the most the person wants to pay", () => {
    expect(checkHire({ fields, max_sol: "0.01" }, service())).toMatchObject({ ok: false, problems: ["This service costs 0.02 SOL. That is above the 0.01 SOL you allowed."] });
    expect(checkHire({ fields, max_usdc: "1" }, service({ price: USDC }))).toMatchObject({ ok: false, problems: ["This service costs 2.00 USDC. That is above the 1.00 USDC you allowed."] });
    expect(checkHire({ fields, max_sol: "1" }, service({ price: USDC }))).toMatchObject({ ok: false, problems: ["This service costs 2.00 USDC. Give the most you pay as max_usdc."] });
  });
  it("keeps a limit in dollars for a price in SOL, by the price of the moment", () => {
    expect(checkHire({ fields, max_usdc: "2.00" }, service())).toMatchObject({ ok: true, notes: ["This service is paid in SOL: 0.02 SOL, about 2.00 USDC now."] });
    expect(checkHire({ fields, max_usdc: "1.99" }, service())).toMatchObject({ ok: false, problems: ["This service costs 0.02 SOL, about 2.00 USDC now. That is above the 1.99 USDC you allowed."] });
    const unknown = service({ price: { mint: null, decimals: 9, units: "20000000", lamports: "20000000", usdCents: null } });
    expect(checkHire({ fields, max_usdc: "2.00" }, unknown)).toMatchObject({ ok: false, problems: ["This service costs 0.02 SOL. Give the most you pay as max_sol."] });
  });

  it.each([
    [{ state: "paused" }, "This service is not on offer now."],
    [{ details: "unavailable" }, "The description of this service could not be read. Try again later."],
    [{ deliverySecs: null }, "The provider set no time to deliver, so this service cannot be hired."],
    [{ price: { mint: "So11111111111111111111111111111111111111112", decimals: 9, units: "1", lamports: "1", usdCents: null } }, "This service is priced in a currency that cannot be paid from here."],
    [{ supplier: {} }, "This service passes work on to another provider. It can be hired in the AgenC app only."],
  ])("says why it cannot be hired: %j", (more, problem) => {
    expect(checkHire({ fields }, service(more))).toMatchObject({ ok: false, problems: [problem] });
  });
});
