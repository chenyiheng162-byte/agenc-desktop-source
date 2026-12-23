/**
 * Antigravity CLI runs here only on a Gemini API key (product decision, 2026-11-26). Google's Antigravity FAQ says wrapping agy
 * in third-party apps is not supported on its consumer plans (Google AI Free, Pro or Ultra) and points other apps to a
 * Gemini API key or a business account. agy reports no account type Desktop can read, so a business sign-in cannot be
 * told from a consumer one: Desktop offers Antigravity only when a Gemini API key is set, and hands that key to agy as
 * GEMINI_API_KEY, the name its docs give (agentEnvironmentNames.ts).
 */
import type { ConfiguredPlace } from "../configuredEndpoints.js";
import { configured } from "../providerEnvOverrides.js";

export const ANTIGRAVITY_NEEDS_KEY = "Antigravity needs a Gemini API key in Settings > Providers.";
export const GEMINI_KEY_ENV = "GEMINI_API_KEY";
/** agy knows only Google's own endpoint. A key for another server does not go there. */
export const ANTIGRAVITY_KEY_ELSEWHERE = "Your Gemini API key is for another server, so Antigravity cannot use it.";
export const ANTIGRAVITY_KEY_UNKNOWN = "config.toml cannot be read, so AgenC does not know which server your Gemini API key is for.";
export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";

/** Where Desktop finds a Gemini API key: the one saved in Settings > Providers, then Desktop's own environment. */
export interface GeminiKeySource {
  readonly savedKeyNames: () => readonly string[];
  readonly savedKey: (name: string) => string | undefined;
  readonly environment: () => NodeJS.ProcessEnv;
  /** Where Core's config.toml says the Gemini key belongs. */
  readonly place?: () => ConfiguredPlace;
}

const present = (value: string | undefined): value is string => typeof value === "string" && value.trim().length > 0;

/** Whether a key is set, without reading the key store's secret (no keychain prompt). */
export function hasGeminiKey(source: GeminiKeySource | undefined): boolean {
  if (source === undefined) return false;
  try {
    if (source.savedKeyNames().includes(GEMINI_KEY_ENV)) return true;
  } catch {
    // An unreadable key store holds no usable key.
  }
  return present(source.environment()[GEMINI_KEY_ENV]);
}

/** Whether an address is Google's own, judged as config.toml's is (configuredEndpoints.ts). */
function googles(address: string): boolean {
  try { return new URL(address.trim()).origin === new URL(GEMINI_ENDPOINT).origin; } catch { return false; }
}

/** Why the key does not go to Google: config.toml, or for a key of the environment the address set beside it. Undefined when it may. */
function notForGoogle(source: GeminiKeySource, saved: boolean): string | undefined {
  const place = source.place?.() ?? "public";
  if (place === "unknown") return ANTIGRAVITY_KEY_UNKNOWN;
  const beside = source.environment().GEMINI_BASE_URL;
  return place === "elsewhere" || (!saved && configured(beside) && !googles(beside)) ? ANTIGRAVITY_KEY_ELSEWHERE : undefined;
}

/** Why Antigravity cannot start a chat here, or undefined when a Gemini API key is set. */
export function antigravityUnavailable(source: GeminiKeySource | undefined): string | undefined {
  if (source === undefined || !hasGeminiKey(source)) return ANTIGRAVITY_NEEDS_KEY;
  let saved = false;
  try { saved = source.savedKeyNames().includes(GEMINI_KEY_ENV); } catch { /* an unreadable key store holds no usable key */ }
  return notForGoogle(source, saved);
}

/** The variable agy starts with. Throws the plain reason when no key can be read. */
export function antigravityKeyEnv(source: GeminiKeySource | undefined): Record<string, string> {
  if (source !== undefined) {
    let saved: string | undefined;
    try { saved = source.savedKeyNames().includes(GEMINI_KEY_ENV) ? source.savedKey(GEMINI_KEY_ENV) : undefined; } catch { saved = undefined; }
    const key = present(saved) ? saved : source.environment()[GEMINI_KEY_ENV];
    if (present(key)) {
      const reason = notForGoogle(source, present(saved));
      if (reason !== undefined) throw new Error(reason);
      return { [GEMINI_KEY_ENV]: key.trim() };
    }
  }
  throw new Error(ANTIGRAVITY_NEEDS_KEY);
}
