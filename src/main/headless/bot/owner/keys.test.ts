import { describe, expect, it } from "vitest";
import { KeyReader, type Key } from "./keys.js";

const read = (...chunks: (string | number[])[]): Key[] => {
  const reader = new KeyReader();
  return chunks.flatMap((chunk) => reader.push(typeof chunk === "string" ? Buffer.from(chunk, "latin1") : Uint8Array.from(chunk)));
};
const kinds = (keys: Key[]) => keys.map((key) => key.kind === "char" ? String.fromCharCode(key.code) : key.kind);

describe("keys", () => {
  it("reads letters, Return, erasing and the two ways to quit", () => {
    expect(kinds(read("a B\r", "\n", "\x7f\x08", "\x03\x04"))).toEqual(["a", " ", "B", "enter", "enter", "erase", "erase", "quit", "quit"]);
  });
  it("takes CR LF for one Return", () => {
    expect(kinds(read("x\r\ny"))).toEqual(["x", "enter", "y"]);
  });
  it("reads arrows in both spellings, also cut in two by a slow line", () => {
    expect(kinds(read("\x1b[A\x1bOB", "\x1b", "[", "C"))).toEqual(["up", "down", "right"]);
  });
  it("tells the Esc key from the start of a sequence", () => {
    const reader = new KeyReader();
    expect(reader.push(Buffer.from("\x1b"))).toEqual([]);
    expect(reader.waiting).toBe(true);
    expect(reader.flush()).toEqual([{ kind: "escape" }]);
    expect(reader.waiting).toBe(false);
  });
  it("reports a letter outside English once, however many bytes it has", () => {
    expect(kinds(read([0xc3, 0xa4, 0x61, 0xf0, 0x9f, 0x98, 0x80]))).toEqual(["foreign", "a", "foreign"]);
  });
  it("marks what came from the clipboard, and nothing in it is a key", () => {
    expect(kinds(read("\x1b[200~yes\r\x03\x1b[A\x1b[201~n"))).toEqual(["paste", "pasted", "pasted", "pasted", "n"]);
  });
  it("takes a press and a release on one spot for a tap, and a swipe for nothing", () => {
    expect(read("\x1b[<0;10;5M\x1b[<0;11;5m")).toEqual([{ kind: "tap", x: 10, y: 5 }]);
    expect(read("\x1b[<0;10;5M\x1b[<0;40;5m")).toEqual([]);
    expect(read("\x1b[<2;10;5M\x1b[<2;10;5m")).toEqual([]);
    expect(kinds(read("\x1b[<64;1;1M\x1b[<65;1;1M"))).toEqual(["up", "down"]);
  });
  it("does not wait for ever on noise that looks like a sequence", () => {
    expect(kinds(read(`\x1b[${"1;".repeat(40)}`)).at(0)).toBe("other");
  });
});
