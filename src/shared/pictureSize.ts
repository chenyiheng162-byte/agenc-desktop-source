/**
 * How large a picture is, read from its first bytes, before anything draws it.
 *
 * A drawn picture takes four bytes for every point, whatever the size of its
 * file: a file of a few kilobytes can take gigabytes. So Market asks here
 * before it draws a picture that came with a delivery, and draws none whose
 * size this cannot read.
 */

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** The most points of a picture Market draws: 5000 by 5000, about 100 MB once drawn. */
export const MAX_SHOWN_POINTS = 25_000_000;

const starts = (bytes: Uint8Array, at: number, text: string): boolean =>
  bytes.length >= at + text.length && [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

function png(view: DataView, bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 24 || view.getUint32(8) !== 13 || !starts(bytes, 12, "IHDR")) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The size stands in the frame header (SOF), after segments that say how long they are. */
function jpeg(view: DataView, bytes: Uint8Array): PictureSize | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Any number of 0xff may stand before a marker.
    if (marker === 0xff) { at += 1; continue; }
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) return at + 9 <= bytes.length ? { width: view.getUint16(at + 7), height: view.getUint16(at + 5) } : null;
    // Picture data, the end or a marker without a length before the frame header: no size that can be trusted.
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) return null;
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** A frame may reach past the size a GIF names first, so every frame counts. */
function gif(view: DataView, bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 13) return null;
  let width = view.getUint16(6, true);
  let height = view.getUint16(8, true);
  const colours = (flags: number): number => (flags & 0x80) === 0 ? 0 : 3 * 2 ** ((flags & 7) + 1);
  const afterBlocks = (from: number): number => {
    let next = from;
    while (next < bytes.length && bytes[next] !== 0) next += bytes[next]! + 1;
    return next + 1;
  };
  let at = 13 + colours(bytes[10]!);
  while (at < bytes.length) {
    if (bytes[at] === 0x21) at = afterBlocks(at + 2);
    else if (bytes[at] === 0x2c && at + 10 <= bytes.length) {
      width = Math.max(width, view.getUint16(at + 1, true) + view.getUint16(at + 5, true));
      height = Math.max(height, view.getUint16(at + 3, true) + view.getUint16(at + 7, true));
      at = afterBlocks(at + 11 + colours(bytes[at + 9]!));
    } else return bytes[at] === 0x3b ? { width, height } : null;
  }
  return { width, height };
}

function webp(view: DataView, bytes: Uint8Array): PictureSize | null {
  if (bytes.length < 30) return null;
  const three = (at: number): number => view.getUint16(at, true) + bytes[at + 2]! * 0x10000;
  if (starts(bytes, 12, "VP8X")) return { width: three(24) + 1, height: three(27) + 1 };
  if (starts(bytes, 12, "VP8L") && bytes[20] === 0x2f) {
    const packed = view.getUint32(21, true);
    return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
  }
  if (starts(bytes, 12, "VP8 ") && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  return null;
}

/** The size of a PNG, JPEG, GIF or WebP picture, or null when its bytes do not say one. */
export function pictureSize(bytes: Uint8Array): PictureSize | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = starts(bytes, 0, "\u0089PNG\r\n\u001a\n") ? png(view, bytes)
    : bytes[0] === 0xff && bytes[1] === 0xd8 ? jpeg(view, bytes)
    : starts(bytes, 0, "GIF8") ? gif(view, bytes)
    : starts(bytes, 0, "RIFF") && starts(bytes, 8, "WEBP") ? webp(view, bytes)
    : null;
  return size !== null && size.width > 0 && size.height > 0 ? size : null;
}

/** Why a picture is not drawn here, for the person, or null when it is. */
export function pictureProblem(bytes: Uint8Array): string | null {
  const size = pictureSize(bytes);
  if (size === null) return "This picture cannot be shown here. You can save it.";
  return size.width * size.height > MAX_SHOWN_POINTS ? "This picture is too large to show here. You can save it." : null;
}
