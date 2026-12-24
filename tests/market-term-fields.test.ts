// The form for a service's terms speaks in dollars, minutes and percent. What is kept stays in whole cents, seconds and
// basis points: a value nobody typed over comes back exactly as it was, whatever else is saved.
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SellerTermsEditor, useSellerTerms } from "../src/renderer/src/components/market/SellerTermsEditor.js";
import { AT_ONCE, DOLLARS, DOLLARS_OR_NONE, MINUTES, PERCENT, useTermField, type TermUnit } from "../src/renderer/src/components/market/termFields.js";
import { DEFAULT_SELLER_TERMS, sellerTermsProblem, type SellerTerms } from "../src/vendor/agenc-wallet/seller-terms.js";
import type { OfferView } from "../src/vendor/agenc-wallet/types.js";
import { parseDollars } from "../src/renderer/src/market.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const range = (from: number, to: number, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
/** What each kept value reads as, and what the untouched field gives back. */
function opened(unit: TermUnit, values: readonly number[]): { text: string; value: number | null }[] {
  let out: { text: string; value: number | null }[] = [];
  function Fields() { out = values.map(value => { const { text, value: back } = useTermField(unit, value); return { text, value: back }; }); return null; }
  renderToStaticMarkup(createElement(Fields));
  return out;
}

describe("a kept value nobody typed over", () => {
  const LARGE = [10_000, 99_999, 123_456_789, Number.MAX_SAFE_INTEGER];
  it.each([
    ["cents to keep", DOLLARS, [...range(0, 5_000), ...LARGE]],
    ["cents for AI", DOLLARS_OR_NONE, [...range(1, 5_000), ...LARGE]],
    ["seconds to deliver", MINUTES, [...range(1, 7_400), 86_399, 86_400, 604_801, 31_535_999, 31_536_000]],
    ["basis points", PERCENT, range(0, 2_000)],
    ["jobs at the same time", AT_ONCE, [...range(0, 1_000), 65_535]],
  ] as const)("comes back unchanged: %s", (_name, unit, values) => {
    expect(opened(unit, values).map(field => field.value)).toEqual(values);
  });

  it("is shown exactly, also a time that is no whole number of minutes", () => {
    expect(opened(MINUTES, [3_600, 60, 100, 59, 1, 121, 3_661, 604_801]).map(field => field.text))
      .toEqual(["60", "1", "1 minute 40 seconds", "59 seconds", "1 second", "2 minutes 1 second", "61 minutes 1 second", "10080 minutes 1 second"]);
    expect(opened(DOLLARS, [0, 5, 29, 115, 150, 10_000]).map(field => field.text)).toEqual(["0.00", "0.05", "0.29", "1.15", "1.50", "100.00"]);
    expect(opened(PERCENT, [0, 1, 50, 100, 250, 1_000, 2_000]).map(field => field.text)).toEqual(["0", "0.01", "0.5", "1", "2.5", "10", "20"]);
    expect(opened(AT_ONCE, [0, 1, 5]).map(field => field.text)).toEqual(["", "1", "5"]);
  });
});

describe("a typed value", () => {
  it("is read digit by digit, never through a float", () => {
    for (const cents of [...range(0, 20_000), 435, 820, 110, 1_999_999_999]) expect(DOLLARS.read(DOLLARS.show(cents))).toBe(cents);
    for (const bps of range(0, 2_000)) expect(PERCENT.read(PERCENT.show(bps))).toBe(bps);
    // Each of these is off by a hair as a number of dollars times a hundred.
    expect(["1.1", "8.2", "4.35", "0.29", "1.15", "2.675"].map(DOLLARS.read)).toEqual([110, 820, 435, 29, 115, NaN]);
    expect(["2.5", "0.07", "12.5", "7"].map(PERCENT.read)).toEqual([250, 7, 1_250, 700]);
    expect(["2", "90", " 15 ", "10080"].map(MINUTES.read)).toEqual([120, 5_400, 900, 604_800]);
  });
  it("is an amount at every key on the way to 1.50, as in the price field beside it", () => {
    expect(["1", "1.", "1.5", "1.50", ".5", ".50"].map(DOLLARS.read)).toEqual([100, 100, 150, 150, 50, 50]);
    expect(["2", "2.", "2.5", ".5"].map(PERCENT.read)).toEqual([200, 200, 250, 50]);
    for (const text of ["1", "1.", "1.5", "1.50", ".5", ".50", "."]) expect(parseDollars(text) ?? NaN, text).toBe(DOLLARS.read(text));
  });
  it("is refused when it is no such amount, never guessed", () => {
    for (const text of ["", " ", ".", "1,50", "1.505", "1..5", "-1", "1e3", "one", "1 2"]) expect(DOLLARS.read(text), text).toBeNaN();
    for (const text of ["", "1.5", "1 minute 40 seconds", "-1", "1e3"]) expect(MINUTES.read(text), text).toBeNaN();
    expect(DOLLARS_OR_NONE.read("")).toBeNull();
    expect(AT_ONCE.read("")).toBe(0);
    expect(AT_ONCE.read("two")).toBeNaN();
  });
});

describe("the form", () => {
  let root: Root | undefined, dom: MiniDom, editor: ReturnType<typeof useSellerTerms>;
  afterEach(async () => { await act(async () => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });
  function Form({ offer }: { offer?: OfferView }) {
    editor = useSellerTerms(offer);
    return createElement(SellerTermsEditor, { editor, listed: false, disabled: false, ...(offer && { offer }) });
  }
  async function open(terms?: SellerTerms): Promise<MiniElement> {
    dom = installMiniDom();
    const box = dom.document.body.appendChild(dom.document.createElement("div")) as MiniElement;
    // React looks at the document once, when it is loaded.
    root = (await import("react-dom/client")).createRoot(box as never);
    const price = { lamports: "5000000", usdCents: 50 };
    await act(async () => root!.render(createElement(Form, terms ? { offer: { id: "offer_1", name: "Short poems", summary: "One", price, terms } as unknown as OfferView } : {})));
    return box;
  }
  const field = (box: MiniElement, label: string) => box.querySelectorAll("label").find(one => one.textContent.startsWith(label))!.querySelector("input")! as MiniElement & { value: string };
  const type = async (box: MiniElement, label: string, value: string) => {
    await act(async () => { const input = Object.assign(field(box, label), { type: "text" }); input.value = value; input.dispatchEvent(new MiniEvent("input")); });
  };
  const KEPT: SellerTerms = { minimumMarginCents: 115, modelCapCents: 29, ...DEFAULT_SELLER_TERMS, deliverySecs: 100, operatorFeeBps: 250, operator: "9".repeat(32), maxOpenJobs: 7 };

  it("shows dollars, minutes and percent, and no cents, seconds or basis points to type", async () => {
    const box = await open(KEPT);
    expect(field(box, "Keep at least, per job, in dollars").value).toBe("1.15");
    expect(field(box, "Spend on AI at most, per job, in dollars").value).toBe("0.29");
    expect(field(box, "Time to deliver, in minutes").value).toBe("1 minute 40 seconds");
    expect(field(box, "Operator's share, in percent").value).toBe("2.5");
    expect(field(box, "Jobs at the same time (empty: 5)").value).toBe("7");
    for (const label of box.querySelectorAll("fieldset").at(-1)!.querySelectorAll("label")) expect(label.textContent).not.toMatch(/\b(cents|seconds|basis points)\b/);
    expect(editor.problem).toBeNull();
    expect(editor.changed).toBe(false);
  });

  it("changes one thing and leaves the rest exactly as it was kept", async () => {
    const box = await open(KEPT);
    await type(box, "Tags, separated by commas", "poems");
    expect(editor.terms).toEqual({ ...KEPT, tags: ["poems"] });
    expect(editor.changed).toBe(true);
    await type(box, "Time to deliver, in minutes", "2");
    expect(editor.terms).toEqual({ ...KEPT, tags: ["poems"], deliverySecs: 120 });
    // Typed back, it is what it was again.
    await type(box, "Time to deliver, in minutes", "1 minute 40 seconds");
    await type(box, "Tags, separated by commas", "");
    expect(editor.terms).toEqual(KEPT);
    expect(editor.changed).toBe(false);
  });

  it("leaves out what was never set, as before", async () => {
    const plain = { ...DEFAULT_SELLER_TERMS };
    const box = await open(plain);
    expect(editor.terms).toEqual(plain);
    expect("minimumMarginCents" in editor.terms || "modelCapCents" in editor.terms).toBe(false);
    await type(box, "Spend on AI at most, per job, in dollars", "0.10");
    expect(editor.terms).toEqual({ ...plain, modelCapCents: 10 });
    await type(box, "Spend on AI at most, per job, in dollars", "");
    expect(editor.terms).toEqual(plain);
  });

  it("takes an empty number of jobs as the wallet's own five, which is 0 as before", async () => {
    const box = await open(KEPT);
    await type(box, "Jobs at the same time (empty: 5)", "");
    expect(editor.terms.maxOpenJobs).toBe(0);
    expect(editor.problem).toBeNull();
  });

  it("says a wrong amount in the words of the field, and never saves it", async () => {
    const box = await open(KEPT);
    for (const [label, wrong, right] of [
      ["Keep at least, per job, in dollars", "1,50", "1.50"], ["Spend on AI at most, per job, in dollars", "0", "0.01"],
      ["Time to deliver, in minutes", "0", "1"], ["Time to deliver, in minutes", "525601", "525600"], ["Time to deliver, in minutes", "1.5", "2"],
      ["Operator's share, in percent", "20.01", "20"], ["Jobs at the same time (empty: 5)", "65536", "65535"],
    ] as const) {
      await type(box, label, wrong);
      expect(editor.problem, `${label} ${wrong}`).not.toBeNull();
      expect(editor.problem).not.toMatch(/\b(cents|seconds?|basis points)\b/);
      expect(box.textContent).toContain(editor.problem);
      await type(box, label, right);
      expect(editor.problem, `${label} ${right}`).toBeNull();
      expect(sellerTermsProblem(editor.terms)).toBeNull();
    }
  });

  it("finds no fault with an amount that is still being typed", async () => {
    const box = await open(KEPT);
    for (const [label, texts] of [["Keep at least, per job, in dollars", ["1", "1.", "1.5"]], ["Operator's share, in percent", ["2", "2.", "2.5"]]] as const)
      for (const text of texts) { await type(box, label, text); expect(editor.problem, `${label} ${text}`).toBeNull(); }
    expect(editor.terms).toEqual({ ...KEPT, minimumMarginCents: 150, operatorFeeBps: 250 });
  });

  it("starts a new service with the same terms as before, also after the last one was offered", async () => {
    const box = await open();
    expect(editor.terms).toEqual(DEFAULT_SELLER_TERMS);
    expect(field(box, "Time to deliver, in minutes").value).toBe("60");
    await type(box, "Time to deliver, in minutes", "15");
    await type(box, "Keep at least, per job, in dollars", "0.20");
    await type(box, "Spend on AI at most, per job, in dollars", "0.30");
    await type(box, "Jobs at the same time (empty: 5)", "3");
    expect(editor.terms).toEqual({ ...DEFAULT_SELLER_TERMS, deliverySecs: 900, minimumMarginCents: 20, modelCapCents: 30, maxOpenJobs: 3 });
    await act(async () => editor.reset());
    expect(editor.terms).toEqual(DEFAULT_SELLER_TERMS);
  });
});
