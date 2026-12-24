/** The filter of the closed room, run here step by step as the kernel runs it. What it does in the kernel is in room.test.ts. */
import { describe, expect, it } from "vitest";
import { roomFilter } from "./roomFilter.js";

const PROCESSORS = { x64: 0xc000003e, arm64: 0xc00000b7 } as const;
type Processor = keyof typeof PROCESSORS;

/** One call as the kernel shows it to a filter: its number, the processor, where it came from, six arguments. */
function seen(call: number, args: readonly number[] = [], processor = 0xc000003e): Buffer {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(call >>> 0, 0);
  data.writeUInt32LE(processor >>> 0, 4);
  args.forEach((value, at) => data.writeBigUInt64LE(BigInt(value), 16 + at * 8));
  return data;
}

/** Runs the program. Every jump has to land inside of it, and every way through it has to end with an answer. */
function answerOf(filter: Buffer, data: Buffer): string {
  let held = 0;
  for (let at = 0; at < filter.length / 8; at++) {
    const code = filter.readUInt16LE(at * 8), yes = filter[at * 8 + 2]!, no = filter[at * 8 + 3]!, value = filter.readUInt32LE(at * 8 + 4);
    if (code === 0x20) held = data.readUInt32LE(value);
    else if (code === 0x15) at += held === value ? yes : no;
    else if (code === 0x35) at += held >= value ? yes : no;
    else if (code === 0x45) at += (held & value) !== 0 ? yes : no;
    else if (code === 0x06) return value === 0x7fff0000 ? "allowed" : value === 0x80000000 ? "ended" : `error ${value & 0xffff}`;
    else throw new Error(`No such instruction: ${code}`);
  }
  throw new Error("The filter ends without an answer.");
}

const NUMBERS: Record<Processor, Record<"socket" | "socketpair" | "clone" | "ioctl" | "read" | "execve" | "openat" | "unshare" | "mount" | "keyctl" | "bpf" | "ptrace" | "process_vm_writev", number>> = {
  x64: { socket: 41, socketpair: 53, clone: 56, ioctl: 16, read: 0, execve: 59, openat: 257, unshare: 272, mount: 165, keyctl: 250, bpf: 321, ptrace: 101, process_vm_writev: 311 },
  arm64: { socket: 198, socketpair: 199, clone: 220, ioctl: 29, read: 63, execve: 221, openat: 56, unshare: 97, mount: 40, keyctl: 219, bpf: 280, ptrace: 117, process_vm_writev: 271 },
};

describe.each(Object.keys(PROCESSORS) as Processor[])("the filter of the closed room on %s", name => {
  const filter = roomFilter(name)!, call = NUMBERS[name];
  const ask = (number: number, ...args: number[]) => answerOf(filter, seen(number, args, PROCESSORS[name]));

  it("leaves programs what they need", () => {
    for (const number of [call.read, call.execve, call.openat]) expect(ask(number)).toBe("allowed");
    // Unix, IPv4, IPv6 and netlink.
    for (const family of [1, 2, 10, 16]) expect([ask(call.socket, family, 1), ask(call.socketpair, family, 1)]).toEqual(["allowed", "allowed"]);
    // A thread, a process, and the size of a terminal.
    for (const flags of [0x3d0f00, 0x1200011, 17]) expect(ask(call.clone, flags)).toBe("allowed");
    expect(ask(call.ioctl, 1, 0x5413)).toBe("allowed");
  });

  it("opens no channel that goes by another way than the room's own network", () => {
    // Packets, the kernel's ciphers, Bluetooth, the host of a virtual machine, and what does not exist yet.
    for (const family of [17, 38, 31, 40, 44, 99]) expect([ask(call.socket, family, 1), ask(call.socketpair, family, 1)]).toEqual(["error 97", "error 97"]);
    for (const number of [425, 426, 427]) expect(ask(number)).toBe("error 38");
  });

  it("makes no room inside the room, and reaches no keys of the kernel", () => {
    for (const number of [call.unshare, call.mount, call.keyctl, call.bpf]) expect(ask(number)).toBe("error 1");
    // Nor the memory and the files of another program in it.
    for (const number of [call.ptrace, call.process_vm_writev, 438]) expect(ask(number)).toBe("error 1");
    expect(ask(call.clone, 0x10000011)).toBe("error 1");
    for (const number of [428, 429, 435, 442]) expect(ask(number)).toBe("error 38");
    for (const typed of [0x5412, 0x541c]) expect(ask(call.ioctl, 0, typed)).toBe("error 1");
  });

  it("ends a program that speaks to the kernel as on another processor", () => {
    expect(answerOf(filter, seen(call.read, [], 0x40000003))).toBe("ended");
  });

  it("answers every call there is", () => {
    for (let number = 0; number < 1_024; number++) expect(ask(number, number, number)).toMatch(/^(allowed|error \d+)$/);
  });
});

it("does not know the second set of numbers of x64, and no other processor", () => {
  expect(answerOf(roomFilter("x64")!, seen(0x40000000 + 41, [40, 1]))).toBe("error 38");
  expect(roomFilter("riscv64")).toBeNull();
});
