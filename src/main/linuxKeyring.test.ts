import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { loadOrCreateUnlockSecret, newUnlockSecret, secretPath } from "./market/marketSecrets.js";
import {
  LinuxKeyring,
  linuxKeyringAvailable,
  runSecretTool,
  secretToolPath,
  type SecretToolResult,
  type SecretToolRunner,
} from "./linuxKeyring.js";

const ok = (stdout = ""): SecretToolResult => ({ status: 0, stdout, stderr: "" });
const noMatch: SecretToolResult = { status: 1, stdout: "", stderr: "" };

/** A stand-in for secret-tool that keeps items in memory and records each call. While `locked`, it answers as the real one does when nobody unlocks the keyring. */
function fakeTool(): { run: SecretToolRunner; calls: { args: readonly string[]; input: string | undefined }[]; items: Map<string, string>; locked: boolean } {
  const items = new Map<string, string>();
  const calls: { args: readonly string[]; input: string | undefined }[] = [];
  const run: SecretToolRunner = (args, input) => {
    calls.push({ args, input });
    const [verb, ...rest] = args;
    const attributes = rest.filter((argument) => !argument.startsWith("--")).join(" ");
    if (verb === "search") return ok(items.has(attributes) ? "[/1]\nlabel = Test item\n" : "");
    if (tool.locked) return verb === "store" ? { status: 1, stdout: "", stderr: "secret-tool: Cannot create an item in a locked collection" } : noMatch;
    if (verb === "store") {
      items.set(attributes, input ?? "");
      return ok();
    }
    if (verb === "lookup") {
      const value = items.get(attributes);
      return value === undefined ? noMatch : ok(value);
    }
    if (verb === "clear") {
      // Like the real tool: clearing nothing exits 1 without a message.
      return items.delete(attributes) ? ok() : noMatch;
    }
    return { status: 2, stdout: "", stderr: "usage" };
  };
  const tool = { run, calls, items, locked: false };
  return tool;
}

describe("the Linux keyring adapter", () => {
  it("stores a secret through stdin and reads the same value back", () => {
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    keyring.set("svc", "acct", "c2VjcmV0");
    expect(keyring.get("svc", "acct")).toBe("c2VjcmV0");

    const store = tool.calls[0]!;
    expect(store.args).toEqual(["store", "--label=Test item", "service", "svc", "account", "acct"]);
    expect(store.input).toBe("c2VjcmV0");
    // The secret travels on stdin only.
    for (const call of tool.calls) expect(call.args.join(" ")).not.toContain("c2VjcmV0");
  });

  it("reports an item that is not there as undefined, not as an error", () => {
    const keyring = new LinuxKeyring("Test item", fakeTool().run);
    expect(keyring.get("svc", "missing")).toBeUndefined();
  });

  it("throws when the keyring answers with an error instead of guessing the item is gone", () => {
    const locked: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "secret-tool: Cannot unlock" });
    expect(() => new LinuxKeyring("Test item", locked).get("svc", "acct")).toThrowError(/could not be read/);
    const crashed: SecretToolRunner = () => ({ status: null, stdout: "", stderr: "", error: new Error("ETIMEDOUT") });
    expect(() => new LinuxKeyring("Test item", crashed).get("svc", "acct")).toThrowError(/could not be read/);
  });

  it("tells an item in a locked keyring from one that is not there", () => {
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    keyring.set("svc", "acct", "c2VjcmV0");
    tool.locked = true;
    expect(() => keyring.get("svc", "acct")).toThrowError(/could not be read/);
    expect(() => keyring.delete("svc", "acct")).toThrowError(/could not delete/);
    expect(keyring.get("svc", "missing")).toBeUndefined();
    keyring.delete("svc", "missing");
    tool.locked = false;
    expect(keyring.get("svc", "acct")).toBe("c2VjcmV0");
    // A search that fails says nothing about the item.
    const broken: SecretToolRunner = (args) => (args[0] === "search" ? { status: 1, stdout: "", stderr: "no bus" } : noMatch);
    expect(() => new LinuxKeyring("Test item", broken).get("svc", "acct")).toThrowError(/could not be read/);
  });

  it("refuses a store that the keyring did not really keep", () => {
    const tool = fakeTool();
    const forgetful: SecretToolRunner = (args, input) => (args[0] === "store" ? ok() : tool.run(args, input));
    expect(() => new LinuxKeyring("Test item", forgetful).set("svc", "acct", "c2VjcmV0")).toThrowError(/did not keep/);

    const mangling: SecretToolRunner = (args, input) =>
      args[0] === "store" ? tool.run(args, `${input ?? ""}x`) : tool.run(args, input);
    expect(() => new LinuxKeyring("Test item", mangling).set("svc", "acct", "c2VjcmV0")).toThrowError(/did not keep/);
  });

  it("refuses a failed store, and values it could not store faithfully", () => {
    const failing: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "no keyring" });
    expect(() => new LinuxKeyring("Test item", failing).set("svc", "acct", "c2VjcmV0")).toThrowError(/could not store/);
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    expect(() => keyring.set("svc", "acct", "")).toThrowError(/could not store/);
    expect(() => keyring.set("svc", "acct", "two\nlines")).toThrowError(/could not store/);
    expect(tool.calls).toHaveLength(0);
  });

  it("deletes an item, and treats one that is already gone as deleted", () => {
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    keyring.set("svc", "acct", "c2VjcmV0");
    keyring.delete("svc", "acct");
    expect(keyring.get("svc", "acct")).toBeUndefined();
    keyring.delete("svc", "acct");
    const failing: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "secret-tool: no keyring" });
    expect(() => new LinuxKeyring("Test item", failing).delete("svc", "acct")).toThrowError(/could not delete/);
  });
});

describe("the wallet's key in a locked keyring", () => {
  const sealer = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" };
  function wallet() {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-locked-keyring-"));
    onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }));
    const tool = fakeTool();
    const options = { userDataPath, sealer, keychain: new LinuxKeyring("AgenC wallet key", tool.run), keychainKind: "linux-keyring" as const };
    const secret = loadOrCreateUnlockSecret(options);
    mkdirSync(join(userDataPath, "wallet", "mainnet"), { recursive: true });
    writeFileSync(join(userDataPath, "wallet", "mainnet", "vault.json"), "{}");
    return { options, secret, tool };
  }

  it("is said to be locked, never to be gone", () => {
    const { options, secret, tool } = wallet();
    tool.locked = true;
    expect(() => loadOrCreateUnlockSecret(options)).toThrowError(/could not be read from your keyring\. .* Unlock your keyring and try again/);
    tool.locked = false;
    expect(loadOrCreateUnlockSecret(options)).toEqual(secret);
    tool.items.clear();
    expect(() => loadOrCreateUnlockSecret(options)).toThrowError(/is not in your keyring any more/);
  });

  it("is not written over when the keyring opens only for the new one", () => {
    const { options, secret, tool } = wallet();
    // The person closes the keyring's question while the old key is looked for, and answers it for the new one.
    const opening: SecretToolRunner = (args, input) => { tool.locked = args[0] !== "store"; return tool.run(args, input); };
    expect(() => newUnlockSecret({ ...options, keychain: new LinuxKeyring("AgenC wallet key", opening) })).toThrowError(/no secure storage/);
    expect([...tool.items.values()]).toEqual([secret.toString("base64")]);
    expect(existsSync(`${secretPath(options.userDataPath)}.new`)).toBe(false);
    expect(JSON.parse(readFileSync(secretPath(options.userDataPath), "utf8"))).toEqual({ sealed: "linux-keyring:v1" });
  });
});

describe("whether a keyring can be reached", () => {
  const installed = (path: string): boolean => path === "/usr/bin/secret-tool";
  const bus = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };

  it("needs Linux, the tool, and a session bus", () => {
    expect(linuxKeyringAvailable("linux", bus, [], installed)).toBe(true);
    expect(linuxKeyringAvailable("darwin", bus, [], installed)).toBe(false);
    expect(linuxKeyringAvailable("win32", bus, [], installed)).toBe(false);
    expect(linuxKeyringAvailable("linux", bus, [], () => false)).toBe(false);
    expect(linuxKeyringAvailable("linux", {}, [], installed)).toBe(false);
  });

  it("finds the session bus by its usual socket when the address is not exported", () => {
    const withSocket = (path: string): boolean => installed(path) || path === "/run/user/1000/bus";
    expect(linuxKeyringAvailable("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, [], withSocket)).toBe(true);
    expect(linuxKeyringAvailable("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, [], installed)).toBe(false);
  });

  it("stays away from the real keyring in a copy started with a mock keychain", () => {
    expect(linuxKeyringAvailable("linux", bus, ["electron", ".", "--use-mock-keychain"], installed)).toBe(false);
    expect(linuxKeyringAvailable("linux", bus, ["electron", ".", "--use-mock-keychain=1"], installed)).toBe(false);
  });

  it("only looks for the tool in fixed system locations", () => {
    expect(secretToolPath((path) => path === "/home/someone/bin/secret-tool")).toBeNull();
    expect(secretToolPath(installed)).toBe("/usr/bin/secret-tool");
  });
});

/**
 * Talks to the real keyring of the session running the tests, so it only runs
 * when asked: `AGENC_TEST_REAL_KEYRING=1 npx vitest run src/main/linuxKeyring.test.ts`.
 * It writes one throwaway item under a random name and removes it again.
 */
describe.skipIf(process.env.AGENC_TEST_REAL_KEYRING !== "1" || !linuxKeyringAvailable())(
  "the Linux keyring adapter against the real keyring",
  () => {
    it("keeps a secret, hands the same bytes back, and forgets it when told to", () => {
      const keyring = new LinuxKeyring("AgenC keyring self-test (safe to delete)", runSecretTool);
      const service = `ai.tetsuo.agenc.desktop.selftest.${randomBytes(8).toString("hex")}`;
      const secret = randomBytes(32).toString("base64");
      expect(keyring.get(service, "probe")).toBeUndefined();
      try {
        keyring.set(service, "probe", secret);
        expect(keyring.get(service, "probe")).toBe(secret);
        // Storing again replaces the item instead of adding a second one.
        const replacement = randomBytes(32).toString("base64");
        keyring.set(service, "probe", replacement);
        expect(keyring.get(service, "probe")).toBe(replacement);
      } finally {
        keyring.delete(service, "probe");
      }
      expect(keyring.get(service, "probe")).toBeUndefined();
      // Deleting something that is not there is not an error.
      keyring.delete(service, "probe");
    });
  },
);
