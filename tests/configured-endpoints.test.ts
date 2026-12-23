// A provider's address in Core's config.toml: the provider's key belongs there, so the app gives it to nothing that would
// send it to the provider's public endpoint.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configuredEndpoint, configuredElsewhere, configuredPlace, coreProviderEnv, type ConfiguredPlace } from "../src/main/configuredEndpoints.js";
import { ANTIGRAVITY_KEY_ELSEWHERE, ANTIGRAVITY_KEY_UNKNOWN, ANTIGRAVITY_NEEDS_KEY, antigravityKeyEnv, antigravityUnavailable, GEMINI_ENDPOINT, type GeminiKeySource } from "../src/main/outsideAgents/antigravityKey.js";
import { PrivateHermes } from "../src/main/outsideAgents/privateHermes.js";
import { goalProviderEnvOverrides } from "../src/main/providerEnvOverrides.js";

let home = "";
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "agenc-endpoints-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });
const config = (text: string): void => writeFileSync(join(home, "config.toml"), text);
const GATEWAY = "https://gateway.example.test/v1";

describe("a provider's address in config.toml", () => {
  it("is read in every form TOML allows, and only for that provider", () => {
    expect(configuredEndpoint("deepseek", home)).toBeNull();
    for (const text of [`[providers.deepseek]\nbase_url = "${GATEWAY}"`, `[providers.deepseek]\nbase_url = '${GATEWAY}' # ours`, `providers.deepseek.base_url = "${GATEWAY}"`,
      `[providers]\ndeepseek = { base_url = "${GATEWAY}" }`, `[providers."deepseek"]\n"base_url" = """${GATEWAY}"""`]) {
      config(text);
      expect(configuredEndpoint("deepseek", home), text).toBe(GATEWAY);
      expect(configuredEndpoint("anthropic", home), text).toBeNull();
    }
    config(`[providers.deepseek]\nbase_url = ""\n[providers.kimi]\nbase_url = "${GATEWAY}"`);
    expect(configuredEndpoint("deepseek", home)).toBeNull();
    // Core's endpoint for Kimi is fixed.
    expect(configuredEndpoint("kimi", home)).toBeNull();
    for (const text of ["not toml", "[providers.deepseek]\nbase_url = 5"]) {
      config(text);
      expect(configuredEndpoint("deepseek", home), text).toBeUndefined();
      expect(configuredElsewhere("deepseek", "https://api.deepseek.com/v1", home)).toBe("config.toml cannot be read");
    }
  });

  it("goes along with the key where Core pairs them, unless the environment has an address", () => {
    const saved = { DEEPSEEK_API_KEY: "invented-saved-key" };
    const env = (environment: NodeJS.ProcessEnv, keys: Record<string, string> = saved) => coreProviderEnv("deepseek", environment, keys, Object.keys(keys), home);
    expect(env({})).toEqual(goalProviderEnvOverrides("deepseek", {}, saved, ["DEEPSEEK_API_KEY"]));
    config(`[providers.deepseek]\nbase_url = "${GATEWAY}"`);
    expect(env({})).toEqual({ DEEPSEEK_API_KEY: "invented-saved-key", DEEPSEEK_BASE_URL: GATEWAY });
    const launched = { DEEPSEEK_API_KEY: "invented-launch-key", DEEPSEEK_BASE_URL: "http://127.0.0.1:8801" };
    expect(env(launched, {})).toEqual(launched);
    config("not toml");
    expect(env({})).toEqual({});
  });
});

describe("another agent that gets the key from Desktop", () => {
  it("Hermes sends it to that address", () => {
    const person = join(home, "person");
    for (const folder of ["hermes-agent", "tools", "installs"]) mkdirSync(join(person, ".hermes", folder), { recursive: true });
    const hermes = new PrivateHermes({ home: person, userDataPath: join(home, "profile"), platform: "darwin", uid: 501, environment: () => ({}),
      savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => "invented-saved-key",
      providerEnv: (provider, environment, saved, names) => coreProviderEnv(provider, environment, saved, names, home),
      endpointUnknown: (provider) => configuredEndpoint(provider, home) === undefined });
    const model = { provider: "deepseek", model: "deepseek-chat" };
    expect(hermes.keyEnv(model)).toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "invented-saved-key", DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" } });
    config(`[providers.deepseek]\nbase_url = "${GATEWAY}"`);
    expect(hermes.keyEnv(model)).toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "invented-saved-key", DEEPSEEK_BASE_URL: GATEWAY } });
    // Nothing is missing then, so nobody is asked for a key.
    config("not toml");
    expect(hermes.keyEnv(model)).toEqual({ ok: false, reason: "config.toml cannot be read, so AgenC does not know which server a DeepSeek key is for." });
  });

  it("Antigravity, which knows only Google's own endpoint, does not get a key for another server", () => {
    const source = (saved: string | undefined, environment: NodeJS.ProcessEnv, place: ConfiguredPlace = "public"): GeminiKeySource => ({
      savedKeyNames: () => (saved === undefined ? [] : ["GEMINI_API_KEY"]), savedKey: () => saved, environment: () => environment, place: () => place });
    const gives = (from: GeminiKeySource) => { try { return antigravityKeyEnv(from); } catch (error) { return (error as Error).message; } };
    for (const [from, answer] of [
      [source("saved", {}), { GEMINI_API_KEY: "saved" }],
      [source(undefined, { GEMINI_API_KEY: "launch" }), { GEMINI_API_KEY: "launch" }],
      // A saved key is not the one that goes with an address in the environment.
      [source("saved", { GEMINI_BASE_URL: GATEWAY }), { GEMINI_API_KEY: "saved" }],
      [source(undefined, { GEMINI_API_KEY: "launch", GEMINI_BASE_URL: GATEWAY }), ANTIGRAVITY_KEY_ELSEWHERE],
      [source("saved", {}, "elsewhere"), ANTIGRAVITY_KEY_ELSEWHERE],
      [source("saved", {}, "unknown"), ANTIGRAVITY_KEY_UNKNOWN],
      [source(undefined, { GEMINI_API_KEY: "launch" }, "unknown"), ANTIGRAVITY_KEY_UNKNOWN],
      [source(undefined, {}, "elsewhere"), ANTIGRAVITY_NEEDS_KEY],
    ] as const) {
      expect(gives(from)).toEqual(answer);
      expect(antigravityUnavailable(from)).toBe(typeof answer === "string" ? answer : undefined);
    }
  });

  it.each([
    ["https://generativelanguage.googleapis.com", true], ["https://generativelanguage.googleapis.com/v1beta/", true],
    ["https://GenerativeLanguage.googleapis.com:443/v1beta/openai", true], [GATEWAY, false], ["http://generativelanguage.googleapis.com/v1beta", false],
    ["https://generativelanguage.googleapis.com.example.test/v1beta", false], ["https://generativelanguage.googleapis.com@example.test/", false],
    ["generativelanguage.googleapis.com", false],
  ] as const)("Antigravity and a key for %s, set beside the key or in config.toml: %s", (address, own) => {
    config(`[providers.gemini]\nbase_url = "${address}"`);
    const key = { savedKeyNames: () => [], savedKey: () => undefined };
    const beside: GeminiKeySource = { ...key, environment: () => ({ GEMINI_API_KEY: "launch", GEMINI_BASE_URL: address }), place: () => "public" };
    const inFile: GeminiKeySource = { ...key, environment: () => ({ GEMINI_API_KEY: "launch" }),
      place: () => configuredPlace("gemini", GEMINI_ENDPOINT, home) };
    for (const source of [beside, inFile]) {
      expect(antigravityUnavailable(source)).toBe(own ? undefined : ANTIGRAVITY_KEY_ELSEWHERE);
      if (own) expect(antigravityKeyEnv(source)).toEqual({ GEMINI_API_KEY: "launch" });
      else expect(() => antigravityKeyEnv(source)).toThrow(ANTIGRAVITY_KEY_ELSEWHERE);
    }
  });
});
