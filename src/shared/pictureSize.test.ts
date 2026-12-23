import { describe, expect, it } from "vitest";
import { MAX_SHOWN_POINTS, pictureProblem, pictureSize } from "./pictureSize.js";

const text = (value: string): number[] => [...value].map(char => char.charCodeAt(0));
const big = (value: number, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => (value >>> (8 * (bytes - 1 - i))) & 255);
const little = (value: number, bytes: number): number[] => big(value, bytes).reverse();
const png = (width: number, height: number, first = "IHDR"): Uint8Array =>
  Uint8Array.from([0x89, ...text("PNG\r\n"), 0x1a, 0x0a, ...big(13, 4), ...text(first), ...big(width, 4), ...big(height, 4), 8, 6, 0, 0, 0]);
const segment = (marker: number, body: number[]): number[] => [0xff, marker, ...big(body.length + 2, 2), ...body];
const frame = (marker: number, width: number, height: number): number[] => segment(marker, [8, ...big(height, 2), ...big(width, 2), 3]);
const jpeg = (...parts: number[][]): Uint8Array => Uint8Array.from([0xff, 0xd8, ...parts.flat(), 0xff, 0xda]);
const gifFrame = (left: number, top: number, width: number, height: number): number[] =>
  [0x2c, ...[left, top, width, height].flatMap(n => little(n, 2)), 0x80, 0, 0, 0, 1, 1, 1, 2, 1, 0, 0];
const gif = (width: number, height: number, ...rest: number[][]): Uint8Array =>
  Uint8Array.from([...text("GIF89a"), ...little(width, 2), ...little(height, 2), 0x80, 0, 0, 0, 0, 0, 255, 255, 255, ...rest.flat(), 0x3b]);
const webp = (kind: string, body: number[]): Uint8Array =>
  Uint8Array.from([...text("RIFF"), 0, 0, 0, 0, ...text("WEBP"), ...text(kind), 0, 0, 0, 0, ...body, ...Array<number>(12).fill(0)]);

describe("the size of a picture", () => {
  it("reads a PNG", () => {
    expect(pictureSize(png(96, 64))).toEqual({ width: 96, height: 64 });
    expect(pictureSize(png(23_000, 23_000))).toEqual({ width: 23_000, height: 23_000 });
    expect(pictureSize(png(96, 64, "tEXt"))).toBeNull();
    expect(pictureSize(png(0, 64))).toBeNull();
  });

  it("reads a JPEG after its other segments", () => {
    const thumbnail = segment(0xe1, [...text("Exif"), 0xff, 0xc0, 0, 11, 8, 0, 16, 0, 16, 1]);
    expect(pictureSize(jpeg(segment(0xe0, text("JFIF")), thumbnail, segment(0xc4, [0, 1]), [0xff], frame(0xc2, 640, 480)))).toEqual({ width: 640, height: 480 });
    expect(pictureSize(jpeg(frame(0xc0, 20_000, 20_000), frame(0xc0, 10, 10)))).toEqual({ width: 20_000, height: 20_000 });
    // Without a frame header, or with a marker that says no length before it, no size counts.
    expect(pictureSize(jpeg(segment(0xe0, text("JFIF"))))).toBeNull();
    for (const marker of [0x01, 0xd0, 0xd7, 0xd8]) expect(pictureSize(jpeg([0xff, marker], frame(0xc0, 640, 480)))).toBeNull();
    expect(pictureSize(jpeg([0], frame(0xc0, 640, 480)))).toBeNull();
  });

  it("reads a GIF with every frame in it", () => {
    const comment = [0x21, 0xfe, 3, ...text("a b"), 0];
    expect(pictureSize(gif(32, 20, comment, gifFrame(0, 0, 32, 20)))).toEqual({ width: 32, height: 20 });
    expect(pictureSize(gif(1, 1, gifFrame(0, 0, 1, 1), comment, gifFrame(5, 10, 60_000, 50_000)))).toEqual({ width: 60_005, height: 50_010 });
    expect(pictureSize(gif(1, 1, [0x77], gifFrame(0, 0, 60_000, 50_000)))).toBeNull();
  });

  it("reads the three kinds of WebP", () => {
    expect(pictureSize(webp("VP8X", [0x10, 0, 0, 0, ...little(16_382, 3), ...little(16_381, 3)]))).toEqual({ width: 16_383, height: 16_382 });
    const packed = 799 + 599 * 2 ** 14;
    expect(pictureSize(webp("VP8L", [0x2f, ...little(packed, 4)]))).toEqual({ width: 800, height: 600 });
    expect(pictureSize(webp("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...little(1024, 2), ...little(768, 2)]))).toEqual({ width: 1024, height: 768 });
    expect(pictureSize(webp("ICCP", [1, 2, 3]))).toBeNull();
  });

  it("answers for any bytes", () => {
    const whole = [png(96, 64), jpeg(segment(0xe0, text("JFIF")), frame(0xc0, 64, 64)), gif(32, 20, gifFrame(0, 0, 32, 20)), webp("VP8X", [0, 0, 0, 0, 9, 0, 0, 9, 0, 0])];
    for (const bytes of whole) for (let length = 0; length <= bytes.length; length++) expect(() => pictureSize(bytes.slice(0, length))).not.toThrow();
    let seed = 7;
    const draw = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
    for (let i = 0; i < 4_000; i++) {
      const bytes = whole[i % whole.length]!.slice();
      for (let n = 0; n < 4; n++) bytes[draw() % bytes.length] = draw();
      expect(() => pictureSize(bytes)).not.toThrow();
    }
  });
});

it("says why a picture is not drawn", () => {
  const side = Math.sqrt(MAX_SHOWN_POINTS);
  expect(pictureProblem(png(side, side))).toBeNull();
  expect(pictureProblem(png(side, side + 1))).toBe("This picture is too large to show here. You can save it.");
  expect(pictureProblem(Uint8Array.from(text("not a picture")))).toBe("This picture cannot be shown here. You can save it.");
});
