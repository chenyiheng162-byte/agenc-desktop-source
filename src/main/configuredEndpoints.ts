/**
 * The address Core's config.toml gives a provider (`[providers.<id>] base_url`), such as a company's gateway. Core sends
 * the provider's key there, so that is where a key saved in the app, or set beside it, belongs. The app itself knows only
 * a provider's public endpoint: with such an address it sends the key nowhere, and hands it to another agent only
 * together with that address. The launch environment's addresses come first in Core and are judged by
 * providerEnvOverrides.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { goalProviderEnvOverrides, PROVIDER_ENV_GROUPS } from "./providerEnvOverrides.js";
import { parse } from "./third-party/smol-toml.mjs";
import { resolveAgencHome } from "../vendor/agenc-sdk/index.js";

const table = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/**
 * That address; null when the file gives the provider none, and undefined when it cannot be read as TOML, which Core
 * does not start with either. A provider whose endpoint is fixed in Core (Kimi, Ollama Cloud) has none.
 */
export function configuredEndpoint(provider: string, agencHome = resolveAgencHome(process.env)): string | null | undefined {
  if (!PROVIDER_ENV_GROUPS.some((group) => group.provider === provider && group.baseUrls.length > 0)) return null;
  let bytes: Buffer;
  try { bytes = readFileSync(join(agencHome, "config.toml")); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined; }
  try {
    const config = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { integersAsBigInt: "asNeeded" });
    const url = table(table(config.providers)?.[provider])?.base_url;
    return url === undefined ? null : typeof url === "string" ? url.trim() || null : undefined;
  } catch { return undefined; }
}

/** Where that file says a provider's key belongs: at its public endpoint, or on another server. Unknown while it cannot be read. */
export type ConfiguredPlace = "public" | "elsewhere" | "unknown";
export function configuredPlace(provider: string, publicEndpoint: string, agencHome?: string): ConfiguredPlace {
  const url = configuredEndpoint(provider, agencHome);
  if (url === null) return "public";
  if (url === undefined) return "unknown";
  try { if (new URL(url).origin === new URL(publicEndpoint).origin) return "public"; } catch { /* no address: Core has the last word */ }
  return "elsewhere";
}

/** Why a provider's key must not go to its public endpoint because of that file, for the end of a sentence; undefined when it may. */
export function configuredElsewhere(provider: string, publicEndpoint: string, agencHome?: string): string | undefined {
  const place = configuredPlace(provider, publicEndpoint, agencHome);
  return place === "public" ? undefined : place === "unknown" ? "config.toml cannot be read" : "config.toml points this provider to another server";
}

/**
 * A provider's key and address as Core uses them now, for another agent that runs on it: as `goalProviderEnvOverrides`
 * pairs them, with config.toml's address where the environment sets none. Nothing while that file cannot be read.
 */
export function coreProviderEnv(provider: string, environment: NodeJS.ProcessEnv, storedKeys: Readonly<Record<string, string>>,
  storedKeyNames: readonly string[], agencHome?: string): Record<string, string> {
  const env = goalProviderEnvOverrides(provider, environment, storedKeys, storedKeyNames);
  const url = configuredEndpoint(provider, agencHome);
  if (url === null) return env;
  if (url === undefined) return {};
  const names = PROVIDER_ENV_GROUPS.find((group) => group.provider === provider)!.baseUrls;
  return names.some((name) => env[name] !== undefined) ? env : { ...env, [names[0]!]: url };
}
