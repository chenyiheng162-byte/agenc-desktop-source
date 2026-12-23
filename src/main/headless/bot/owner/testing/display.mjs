/**
 * For tests only: the few answers of an X display that `owner/x11.ts` asks for: its size, its window manager and the names of
 * its windows. Used by the tests of the owner's screen and by the bench (tools/bot-vm).
 */
const ROOT = 0x100;
const MANAGER = 0x200;
const FIRST = 0x300;
const ATOMS = ["_NET_WM_NAME", "_NET_SUPPORTING_WM_CHECK", "_NET_CLIENT_LIST"];
const padded = (length) => (length + 3) & ~3;
const ids = (list) => {
  const bytes = Buffer.alloc(list.length * 4);
  list.forEach((id, index) => bytes.writeUInt32LE(id, index * 4));
  return bytes;
};

/**
 * Answer one connection as a display does.
 * `size` in pixels, `manager` its window manager's name or null, `windows()` the names of what is open now,
 * `cookie` (hex) keeps everybody else out, `silent` takes the connection and says nothing.
 */
export function answerAsDisplay(socket, { size = [1280, 800], manager = "Xfwm4", windows = () => [], cookie, silent = false } = {}) {
  socket.on("error", () => undefined);
  if (silent) return;
  const property = (window, atom) => {
    const names = windows();
    if (window === ROOT && manager !== null && atom === "_NET_SUPPORTING_WM_CHECK") return ids([MANAGER]);
    if (window === ROOT && manager !== null && atom === "_NET_CLIENT_LIST") return ids(names.map((_, index) => FIRST + index));
    if (atom !== "_NET_WM_NAME") return null;
    const name = window === MANAGER ? manager : names[window - FIRST];
    return typeof name === "string" ? Buffer.from(name) : null;
  };
  let held = Buffer.alloc(0);
  let greeted = false;
  let count = 0;
  const reply = (value, extra = Buffer.alloc(0), detail = 0, units = 0) => {
    const head = Buffer.alloc(32);
    head[0] = 1;
    head[1] = detail;
    head.writeUInt16LE(count & 0xffff, 2);
    head.writeUInt32LE(padded(extra.length) / 4, 4);
    head.writeUInt32LE(value, 8);
    head.writeUInt32LE(units, 16);
    socket.write(Buffer.concat([head, extra, Buffer.alloc(padded(extra.length) - extra.length)]));
  };
  /** The first message: who are you. Answers how long it was, 0 while a part is missing. */
  const greet = () => {
    if (held.length < 12) return 0;
    const [name, data] = [held.readUInt16LE(6), held.readUInt16LE(8)];
    const length = 12 + padded(name) + padded(data);
    if (held.length < length) return 0;
    const start = 12 + padded(name);
    if (cookie !== undefined && held.toString("hex", start, start + data) !== cookie) {
      const words = Buffer.from("No protocol specified\n\0\0");
      const no = Buffer.alloc(8);
      no.writeUInt8(22, 1);
      no.writeUInt16LE(11, 2);
      no.writeUInt16LE(words.length / 4, 6);
      socket.end(Buffer.concat([no, words]));
      return length;
    }
    const vendor = Buffer.from("The test's own display  ");
    const screen = 32 + vendor.length + 8;
    const setup = Buffer.alloc(screen + 40);
    setup.writeUInt16LE(vendor.length, 16);
    setup[20] = 1; // one screen
    setup[21] = 1; // one format
    vendor.copy(setup, 32);
    setup.writeUInt32LE(ROOT, screen);
    setup.writeUInt16LE(size[0], screen + 20);
    setup.writeUInt16LE(size[1], screen + 22);
    const yes = Buffer.alloc(8);
    yes[0] = 1;
    yes.writeUInt16LE(11, 2);
    yes.writeUInt16LE(setup.length / 4, 6);
    socket.write(Buffer.concat([yes, setup]));
    return length;
  };
  socket.on("data", (chunk) => {
    held = Buffer.concat([held, chunk]);
    if (!greeted) {
      const length = greet();
      if (length === 0) return;
      greeted = true;
      held = held.subarray(length);
    }
    while (held.length >= 4 && held.length >= held.readUInt16LE(2) * 4) {
      const request = held.subarray(0, held.readUInt16LE(2) * 4);
      held = held.subarray(request.length);
      count += 1;
      if (request[0] === 16) reply(ATOMS.indexOf(request.toString("latin1", 8, 8 + request.readUInt16LE(4))) + 1);
      else if (request[0] === 20) {
        const atom = ATOMS[request.readUInt32LE(8) - 1];
        const value = property(request.readUInt32LE(4), atom);
        const bits = atom === "_NET_WM_NAME" ? 8 : 32;
        if (value === null) reply(0);
        else reply(1, value, bits, value.length / (bits / 8));
      }
    }
  });
}
