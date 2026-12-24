/**
 * What a command in the closed room may ask the kernel for. bubblewrap gives the room its own files, processes and network.
 * Some doors of the kernel do not go by those: the channel between a virtual machine and its host, the kernel's own store
 * of keys, a new room inside this one with more rights. This filter closes them, with the calls that Flatpak takes away
 * from its programs. What programs, compilers and package managers use stays.
 *
 * A small program for the kernel (classic BPF), eight bytes for each instruction, handed to bubblewrap with --seccomp.
 */
const LOAD = 0x20, IS = 0x15, AT_LEAST = 0x35, HAS = 0x45, END = 0x06;
const ALLOW = 0x7fff0000, STOP = 0x80000000, REFUSE = 0x00050000;
const EPERM = 1, ENOSYS = 38, EAFNOSUPPORT = 97;
/** Where the number of the call, the processor and the first half of the first two arguments stand. */
const CALL = 0, PROCESSOR = 4, FIRST = 16, SECOND = 24;
const NEW_USERS = 0x10000000;
/** Both put letters into a terminal as if a person had typed them. */
const TIOCSTI = 0x5412, TIOCLINUX = 0x541c;
/** Unix, IPv4, IPv6, and netlink, with which programs ask for the room's own addresses. */
const FAMILIES = [0, 1, 2, 10, 16];

interface Calls { processor: number; socket: number; socketpair: number; clone: number; ioctl: number; refused: readonly number[] }
/** The same numbers on every processor. */
const NOT_THERE = [
  425, 426, 427, // io_uring_setup, _enter, _register: they can open a connection without the call for it
  428, 429, 430, 431, 432, 433, 442, 467, // open_tree, move_mount, fsopen, fsconfig, fsmount, fspick, mount_setattr, open_tree_attr
  435, // clone3: its flags stand where a filter cannot read. Programs fall back to clone
];
const CALLS: Partial<Record<string, Calls>> = {
  x64: {
    processor: 0xc000003e, socket: 41, socketpair: 53, clone: 56, ioctl: 16,
    refused: [
      272, 308, 165, 166, 155, 161, // unshare, setns, mount, umount2, pivot_root, chroot
      248, 249, 250, // add_key, request_key, keyctl
      321, 298, 323, 304, // bpf, perf_event_open, userfaultfd, open_by_handle_at
      103, 134, 154, 163, 179, 443, 172, 173, // syslog, uselib, modify_ldt, acct, quotactl, quotactl_fd, iopl, ioperm
      175, 176, 313, 246, 320, 167, 168, 169, // init_module, delete_module, finit_module, kexec_load, kexec_file_load, swapon, swapoff, reboot
      237, 238, 239, 256, 279, 450, // mbind, set_mempolicy, get_mempolicy, migrate_pages, move_pages, set_mempolicy_home_node
      101, 310, 311, 438, // ptrace, process_vm_readv, process_vm_writev, pidfd_getfd: into the memory and the files of another program
    ],
  },
  arm64: {
    processor: 0xc00000b7, socket: 198, socketpair: 199, clone: 220, ioctl: 29,
    refused: [
      97, 268, 40, 39, 41, 51,
      217, 218, 219,
      280, 241, 282, 265,
      116, 89, 60, 443,
      105, 106, 273, 104, 294, 224, 225, 142,
      235, 237, 236, 238, 239, 450,
      117, 270, 271, 438,
    ],
  },
};

type Step = readonly [code: number, value: number, yes?: number, no?: number];

/** The filter for this processor, or null for one that AgenC does not know. Then there is no closed room. */
export function roomFilter(processor: string = process.arch): Buffer | null {
  const calls = CALLS[processor];
  if (!calls) return null;
  const answer = (error: number): Step => [END, REFUSE | error];
  const only = (call: number, ...then: Step[]): Step[] => [[IS, call, 0, then.length], ...then];
  const steps: Step[] = [
    [LOAD, PROCESSOR], [IS, calls.processor, 1, 0], [END, STOP],
    [LOAD, CALL],
    // The second set of numbers of this processor, for programs that nobody builds any more.
    ...(processor === "x64" ? [[AT_LEAST, 0x40000000, 0, 1], answer(ENOSYS)] satisfies Step[] : []),
    ...calls.refused.flatMap(call => only(call, answer(EPERM))),
    ...NOT_THERE.flatMap(call => only(call, answer(ENOSYS))),
    ...[calls.socket, calls.socketpair].flatMap(call => only(call, [LOAD, FIRST],
      ...FAMILIES.map((family, at): Step => [IS, family, FAMILIES.length - at, 0]), answer(EAFNOSUPPORT), [END, ALLOW])),
    ...only(calls.clone, [LOAD, FIRST], [HAS, NEW_USERS, 0, 1], answer(EPERM), [END, ALLOW]),
    ...only(calls.ioctl, [LOAD, SECOND], [IS, TIOCSTI, 1, 0], [IS, TIOCLINUX, 0, 1], answer(EPERM), [END, ALLOW]),
    [END, ALLOW],
  ];
  const filter = Buffer.alloc(steps.length * 8);
  steps.forEach(([code, value, yes = 0, no = 0], at) => {
    filter.writeUInt16LE(code, at * 8);
    filter.writeUInt8(yes, at * 8 + 2);
    filter.writeUInt8(no, at * 8 + 3);
    filter.writeUInt32LE(value >>> 0, at * 8 + 4);
  });
  return filter;
}
