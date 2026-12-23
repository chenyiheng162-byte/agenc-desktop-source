// Preload for tests: every program that loads it sees the time moved by the number of milliseconds in one shared file.
// The clock since boot moves along, as it does over a sleep. performance.now() and timers stay: they stand still while
// a computer sleeps. Tests only.
"use strict";
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const { performance } = require("node:perf_hooks");

const file = process.env.AGENC_TEST_CLOCK;
if (file) {
  const read = fs.readFileSync;
  const RealDate = Date;
  let offset = 0;
  let looked = -Infinity;
  const shift = () => {
    const at = performance.now();
    if (at - looked > 25) {
      looked = at;
      try { offset = Number(read(file, "utf8")) || 0; } catch { /* no jump yet */ }
    }
    return offset;
  };
  const now = () => RealDate.now() + shift();
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self === globalThis.Date ? target : self),
    apply: () => new RealDate(now()).toString(),
    get: (target, key, self) => key === "now" ? now : Reflect.get(target, key, self),
  });
  RealDate.prototype.constructor = globalThis.Date;
  fs.readFileSync = function (path, ...rest) {
    const value = read.call(fs, path, ...rest);
    if (path !== "/proc/uptime" || typeof value !== "string") return value;
    const [up, idle] = value.split(" ");
    return (Number(up) + shift() / 1000).toFixed(2) + " " + idle;
  };
  syncBuiltinESMExports();
}
