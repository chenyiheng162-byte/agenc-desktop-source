// For tests only, loaded before a program with --require: no connection leaves this computer.
const net = require("node:net");
const dns = require("node:dns");

const local = (host) => host === undefined || host === null || host === "" || /^(localhost|127(\.\d{1,3}){3}|::1)$/i.test(String(host));
const refuse = (host) => Object.assign(new Error(`This test stays on this computer: ${host}`), { code: "ENETUNREACH" });

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const options = typeof first === "object" && first !== null ? first
    : typeof first === "number" || /^\d+$/.test(String(first)) ? { host: typeof second === "string" ? second : undefined } : { path: first };
  if (!options.path && !local(options.host)) {
    process.nextTick(() => this.destroy(refuse(options.host)));
    return this;
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (local(host)) return lookup.call(this, host, ...rest);
  process.nextTick(rest.at(-1), refuse(host));
  return {};
};
dns.promises.lookup = async (host) => { throw refuse(host); };
