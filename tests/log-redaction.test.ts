import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guardConsole, hideCredentials, redactForLog } from "../src/main/logRedaction.js";
import { safeTurnFailureMessage } from "../src/main/turn-notification.js";

const INVENTED = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4";

describe("redactForLog", () => {
  it("keeps stack frames readable", () => {
    const error = new Error("relay closed the socket");
    error.stack = "Error: relay closed the socket\n    at ConnectionsBridge.request (/Applications/AgenC.app/Contents/Resources/app.asar/out/main/index.js:4211:17)\n    at async pair (node:internal/process/task_queues:95:5)";
    const text = redactForLog(error);
    expect(text).toContain("relay closed the socket");
    expect(text).toContain("/Applications/AgenC.app/Contents/Resources/app.asar/out/main/index.js:4211:17");
    expect(text).toContain("node:internal/process/task_queues:95:5");
  });
  it("drops URL query strings, fragments and user info but keeps the host and path", () => {
    expect(redactForLog("GET https://relay.example/v1/pair?ticket=abc&x=1#part failed")).toBe("GET https://relay.example/v1/pair?[redacted] failed");
    expect(redactForLog("wss://me:hunter2@relay.example/socket")).toBe("wss://[redacted]@relay.example/socket");
  });
  it("redacts bearer tokens, JWTs and long opaque strings", () => {
    expect(redactForLog("Authorization: Bearer abcdefghijklmnop")).not.toContain("abcdefghijklmnop");
    expect(redactForLog("Authorization: bearer abc")).toBe("Authorization: bearer [redacted]");
    expect(redactForLog("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_value_here")).toBe("jwt [redacted]");
    expect(redactForLog("session 0123456789abcdef0123456789abcdef01 lost")).toBe("session [redacted] lost");
  });
  it.each(["csk-", "nvapi-", "r8_"])("uses the console credential policy for %s diagnostics", prefix => {
    const diagnostic = "Provider refused " + prefix + INVENTED;
    expect(redactForLog(diagnostic)).toBe("Provider refused [redacted]");
    expect(redactForLog(diagnostic)).toBe(hideCredentials(diagnostic));
  });
  it("masks a provider diagnostic before clipping the line", () => {
    const prefix = "ok.\n".repeat(1020);
    expect(redactForLog(prefix + "csk-" + INVENTED)).toBe(prefix + "[redacted]");
  });
  it("bounds the logged length", () => {
    expect(redactForLog("x ".repeat(10_000)).length).toBeLessThanOrEqual(4096);
  });
});

describe("hideCredentials", () => {
  it.each([
    ["an OpenAI, DeepSeek or Qwen key", `Incorrect API key provided: sk-${INVENTED}.`, "Incorrect API key provided: [redacted]."],
    ["an Anthropic key", `invalid x-api-key sk-ant-api03-${INVENTED}`, "invalid x-api-key [redacted]"],
    ["an xAI key", `401 xai-${INVENTED} is disabled`, "401 [redacted] is disabled"],
    ["a Google key", `API key AIzaSy${INVENTED}12345 not valid`, "API key [redacted] not valid"],
    ["a GitHub token", `ghp_${INVENTED}12345678 was refused`, "[redacted] was refused"],
    ["a key without a beginning of its own, by its name", `{"api_key":"${INVENTED}","model":"x"}`, '{"api_key":"[redacted]","model":"x"}'],
    ["a variable", `MISTRAL_API_KEY=${INVENTED} was not accepted`, "MISTRAL_API_KEY=[redacted] was not accepted"],
    ["an address with a key", `POST https://rpc.example.test/v1?api-key=${INVENTED}&x=1 failed`, "POST https://rpc.example.test/v1?api-key=[redacted]&x=1 failed"],
    ["an address with a password", "connect to https://me:hunter2@proxy.example.test:8080 failed", "connect to https://[redacted]@proxy.example.test:8080 failed"],
    ["a bearer token", `Authorization: Bearer ${INVENTED}`, "Authorization: Bearer [redacted]"],
    ["a signed token, also after a dash", `session-eyJ${INVENTED}.${INVENTED}.x`, "session-[redacted]"],
  ])("takes out %s", (_name, text, safe) => { expect(hideCredentials(text)).toBe(safe); });

  it.each([
    "Incorrect API key provided: sk-proj-********************wxyz. You can find your API key at https://platform.openai.com/account/api-keys.",
    "You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY).",
    "The request has 131072 tokens, max_tokens: 128000 is the limit of claude-opus-5-5.",
    "Unexpected token: undefined at /home/me/project/src/index.ts:12:5",
    "session_3f2c1b9e-1111-4222-8333-444455556666 took no answer from agent_0123456789abcdef0123456789abcdef",
    "Add XAI_API_KEY in Settings > Providers.\n  Then try again.",
  ])("leaves %s", (text) => { expect(hideCredentials(text)).toBe(text); });

  it.each([
    ["the beginning of a key", "sk-"], ["a key's beginning with a digit, and a star at the end", "sk-1"], ["the name of a value", "token="],
    ["the beginning of a token", "-eyJ"], ["words with dots", "a."], ["another beginning of a key", "-AIza"], ["a value of its own length", "token=a1", "a1"],
  ])("takes time by a text's length, not by its square: %s, over and over", (_name, first, again = first) => {
    const text = `${first}${again.repeat(120_000 / again.length)}*`;
    const started = performance.now();
    hideCredentials(text);
    expect(performance.now() - started).toBeLessThan(600);
  });

  it("is what a failed turn says in the chat", () => {
    expect(safeTurnFailureMessage(`Error: 401 Invalid key sk-${INVENTED}`)).toBe("401 Invalid key [redacted]");
  });
});

describe("the app log", () => {
  it("has no line with a credential, and every other line as it was printed", () => {
    const lines: unknown[][] = [];
    const write = (...args: unknown[]): void => { lines.push(args); };
    const target = { debug: write, log: write, info: write, warn: write, error: write };
    guardConsole(target);
    target.error("[daemon-bridge] turn error X on session_3f2c1b9e-1111-4222-8333-444455556666:", `bad key sk-${INVENTED}`);
    target.warn("[daemon-bridge] disconnected:", new Error(`GET https://me:pw@core.example.test failed`));
    target.log("[runtime] %s ready in %d ms", "core", 12);
    expect(lines[0]).toEqual(["[daemon-bridge] turn error X on session_3f2c1b9e-1111-4222-8333-444455556666: bad key [redacted]"]);
    expect(lines[1]![0]).toMatch(/^\[daemon-bridge\] disconnected: Error: GET https:\/\/\[redacted\]@core\.example\.test failed\n {4}at /);
    expect(lines[2]).toEqual(["[runtime] core ready in 12 ms"]);
  });

  it("is guarded as the app starts", () => {
    const entry = readFileSync(join(import.meta.dirname, "..", "src/main/index.ts"), "utf8");
    const first = entry.replace(/^\/\*[\s\S]*?\*\/|^\/\/.*$/gm, "").split("\n").find((line) => /^[a-z][A-Za-z.]*\(/.test(line));
    expect(first).toBe("guardConsole();");
  });
});
