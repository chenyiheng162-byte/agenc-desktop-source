/** What a person did in the terminal, read from its bytes: keys, taps and pastes. Nothing here echoes or keeps text. */

export type Key =
  | { readonly kind: "char" | "pasted"; readonly code: number }
  | { readonly kind: "tap"; readonly x: number; readonly y: number }
  | {
      readonly kind: "enter" | "erase" | "escape" | "left" | "right" | "up" | "down" | "quit" | "paste" | "foreign" | "other";
    };

const ESC = 0x1b;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** The longest control sequence a terminal sends. Anything longer is noise. */
const MAX_SEQUENCE = 32;
/** A finger lands on a spot, not on a cell. More than this is a swipe. */
const TAP_COLUMNS = 3;
const TAP_ROWS = 1;

const PLAIN = { A: "up", B: "down", C: "right", D: "left" } as const;

/**
 * Turns terminal bytes into keys. A slow connection can cut a control
 * sequence in two, so an unfinished one waits for its rest: `waiting` says
 * so, and `flush` gives up on it (a lone Esc is the Esc key).
 */
export class KeyReader {
  #held = "";
  #pasting = false;
  #down: { x: number; y: number } | null = null;

  get waiting(): boolean {
    return this.#held.length > 0;
  }

  push(chunk: Uint8Array): Key[] {
    const keys: Key[] = [];
    let index = 0;
    while (index < chunk.length) {
      const byte = chunk[index]!;
      if (this.#held.length > 0 || byte === ESC) {
        index += 1;
        this.#sequence(byte, keys);
        continue;
      }
      index += 1;
      if (this.#pasting) {
        if (byte >= 32 && byte < 127) keys.push({ kind: "pasted", code: byte });
        continue;
      }
      if (byte === 13 || byte === 10) {
        // Return can arrive as CR LF. That is one key.
        if (byte === 13 && chunk[index] === 10) index += 1;
        keys.push({ kind: "enter" });
      } else if (byte === 8 || byte === 127) keys.push({ kind: "erase" });
      else if (byte === 3 || byte === 4) keys.push({ kind: "quit" });
      else if (byte >= 32 && byte < 127) keys.push({ kind: "char", code: byte });
      // One letter outside English is several bytes. Report it once, at its first byte.
      else if (byte >= 0xc0) keys.push({ kind: "foreign" });
      else if (byte < 32) keys.push({ kind: "other" });
    }
    return keys;
  }

  /** The rest never came. */
  flush(): Key[] {
    const held = this.#held;
    this.#held = "";
    if (held.length === 0 || this.#pasting) return [];
    return [{ kind: held === "\x1b" ? "escape" : "other" }];
  }

  #sequence(byte: number, keys: Key[]): void {
    // Two Esc in a row: the first one was the key.
    if (byte === ESC && this.#held.length > 0) {
      keys.push(...this.flush());
    }
    this.#held += String.fromCharCode(byte);
    const held = this.#held;
    if (held.length === 1) return;
    const second = held[1]!;
    const last = held.at(-1)!;
    if (second === "[" || second === "O") {
      const complete = held.length > 2 && last >= "@" && last <= "~";
      if (!complete && held.length < MAX_SEQUENCE) return;
    }
    this.#held = "";
    if (held === PASTE_START) {
      this.#pasting = true;
      keys.push({ kind: "paste" });
      return;
    }
    if (held === PASTE_END) {
      this.#pasting = false;
      return;
    }
    if (this.#pasting) return;
    const mouse = /^\x1b\[<(\d{1,4});(\d{1,5});(\d{1,5})([Mm])$/.exec(held);
    if (mouse) {
      const key = this.#mouse(Number(mouse[1]), Number(mouse[2]), Number(mouse[3]), mouse[4] === "M");
      if (key) keys.push(key);
      return;
    }
    const arrow = held.length === 3 ? PLAIN[last as keyof typeof PLAIN] : undefined;
    keys.push({ kind: arrow ?? "other" });
  }

  #mouse(button: number, x: number, y: number, pressed: boolean): Key | null {
    // A wheel or a two finger scroll reports presses only.
    if (button === 64 || button === 65) return pressed ? { kind: button === 64 ? "up" : "down" } : null;
    if ((button & 3) !== 0 || button >= 32) return null;
    if (pressed) {
      this.#down = { x, y };
      return null;
    }
    const down = this.#down;
    this.#down = null;
    if (!down || Math.abs(down.x - x) > TAP_COLUMNS || Math.abs(down.y - y) > TAP_ROWS) return null;
    return { kind: "tap", x: down.x, y: down.y };
  }
}
