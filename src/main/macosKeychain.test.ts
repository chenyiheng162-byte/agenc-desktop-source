import { describe, expect, it, vi } from "vitest";

import {
  MacosKeychain,
  type SecurityCommandAsker,
  type SecurityCommandRunner,
  type SecurityCommandResult,
} from "./macosKeychain.js";

function result(
  status: number | null,
  stdout = "",
  error?: unknown,
): SecurityCommandResult {
  return { status, stdout, ...(error === undefined ? {} : { error }) };
}

describe("MacosKeychain command boundary", () => {
  it("writes a generic password through stdin, never argv", () => {
    const secret = "sk-provider-secret";
    const run = vi.fn<SecurityCommandRunner>(() => result(0));
    const keychain = new MacosKeychain(run);

    keychain.set("service-id", "DASHSCOPE_API_KEY", secret);

    expect(run).toHaveBeenCalledOnce();
    const [args, input] = run.mock.calls[0]!;
    expect(args).toEqual([
      "add-generic-password",
      "-a",
      "DASHSCOPE_API_KEY",
      "-s",
      "service-id",
      "-U",
      "-w",
    ]);
    expect(args).not.toContain(secret);
    expect(input).toBe(`${secret}\n${secret}\n`);
  });

  it("reads the exact secret and removes only security's final newline", () => {
    const run = vi.fn<SecurityCommandRunner>(() =>
      result(0, "sk-provider-secret\n"),
    );
    const keychain = new MacosKeychain(run);

    expect(keychain.get("service-id", "MODEL_API_KEY")).toBe(
      "sk-provider-secret",
    );
    expect(run).toHaveBeenCalledWith([
      "find-generic-password",
      "-a",
      "MODEL_API_KEY",
      "-s",
      "service-id",
      "-w",
    ]);
  });

  it("keeps missing-item deletion idempotent", () => {
    const run = vi.fn<SecurityCommandRunner>(() => result(44));
    const keychain = new MacosKeychain(run);

    expect(() => keychain.delete("service-id", "MODEL_API_KEY")).not.toThrow();
    expect(keychain.get("service-id", "MODEL_API_KEY")).toBeUndefined();
  });

  it("asks for another program's entry without holding the app up, and says a refusal without its text", async () => {
    let answer!: (result: SecurityCommandResult) => void;
    const asker = vi.fn<SecurityCommandAsker>(() => new Promise((resolve) => { answer = resolve; }));
    const run = vi.fn<SecurityCommandRunner>();
    const keychain = new MacosKeychain(run, asker);
    const asked = (reply: SecurityCommandResult) => {
      const outcome = keychain.ask("Chromium Safe Storage", "Chromium");
      answer(reply);
      return outcome;
    };
    expect(await asked(result(0, "aW52ZW50ZWQ=\n"))).toBe("aW52ZW50ZWQ=");
    expect(await asked(result(44))).toBeUndefined();
    // Deny is exit code 128 (user canceled); a question nobody answered ends with the time it had.
    for (const refusal of [result(128, "aW52ZW50ZWQ="), result(null, "aW52ZW50ZWQ=", new Error("aW52ZW50ZWQ="))]) {
      await expect(asked(refusal)).rejects.toThrow(/^macOS Keychain could not read the provider key safely$/);
    }
    expect(asker.mock.calls).toEqual(Array(4).fill([["find-generic-password", "-a", "Chromium", "-s", "Chromium Safe Storage", "-w"]]));
    expect(run).not.toHaveBeenCalled();
  });

  it("redacts command failures even if the boundary exposes sensitive text", () => {
    const secret = "sk-must-not-escape";
    const run = vi.fn<SecurityCommandRunner>(() =>
      result(1, secret, new Error(secret)),
    );
    const keychain = new MacosKeychain(run);

    let message = "";
    try {
      keychain.set("service-id", "MODEL_API_KEY", secret);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("macOS Keychain could not store the provider key safely");
    expect(message).not.toContain(secret);
  });
});
