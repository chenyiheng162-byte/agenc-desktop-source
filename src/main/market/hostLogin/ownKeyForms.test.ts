/**
 * An own key goes to its provider's own address. Each agent's settings can name another address in every form its file
 * format allows, so each reader reads them as the format says, or reads no key.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HERMES_UNREADABLE_LINE, hermesOwnEndpointLine, readGrokKey, readHermesOwn, readOpenCodeKey, readPiKey } from "./ownKeys.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = (files: Record<string, string>): string => {
  const d = mkdtempSync(join(tmpdir(), "own-forms-")); dirs.push(d);
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(d, name, ".."), { recursive: true }); writeFileSync(join(d, name), text); }
  return d;
};
const KEY = "invented-key-0123456789abcdef";
const ELSEWHERE = "https://gateway.example.test/v1";

describe("Grok Build's config.toml", () => {
  const read = (toml: string) => readGrokKey({ GROK_HOME: folder({ "config.toml": toml }) });
  const section = `[model.grok-build]\napi_key = "${KEY}"\n`;

  it.each([
    ["a literal string", `${section}base_url = '${ELSEWHERE}'\n`],
    ["a multi-line string", `${section}base_url = """${ELSEWHERE}"""\n`],
    ["a multi-line literal string", `${section}base_url = '''\n${ELSEWHERE}'''\n`],
    ["an escape in the text", `${section}base_url = "https\\u003a//gateway.example.test/v1"\n`],
    ["a quoted name", `${section}"base_url" = "${ELSEWHERE}"\n`],
    ["an escape in the name", `${section}"base\\u005furl" = "${ELSEWHERE}"\n`],
    ["a dotted name before every section", `model.grok-build.base_url = "${ELSEWHERE}"\nmodel.grok-build.api_key = "${KEY}"\n`],
    ["an inline table", `[model]\ngrok-build = { api_key = "${KEY}", base_url = "${ELSEWHERE}" }\n`],
    ["something that is no text", `${section}base_url = ["${ELSEWHERE}"]\n`],
    ["an address for all of its models", `${section}[endpoints]\nmodels_base_url = "${ELSEWHERE}"\n`],
    ["xAI's name in another address", `${section}base_url = "https://api.x.ai.example.test/v1"\n`],
    ["xAI's address without https", `${section}base_url = "http://api.x.ai/v1"\n`],
    ["a port of its own at xAI's name", `${section}base_url = "https://api.x.ai:8443/v1"\n`],
  ])("gives no key when it names another address with %s", (_form, toml) => { expect(read(toml)).toBeNull(); });

  it.each([
    ["the plain form", section],
    ["literal strings", `[model.grok-build]\napi_key = '${KEY}'\nbase_url = 'https://api.x.ai/v1'\n`],
    ["quoted names", `["model"."grok-build"]\n"api_key" = "${KEY}"\n`],
    ["an inline table", `model = { grok-build = { api_key = "${KEY}" } }\n`],
    ["another model's own address", `${section}[model.other]\nbase_url = "${ELSEWHERE}"\napi_key = "another-key-0123456789"\n`],
    ["an MCP server's address", `${section}[mcp_servers.docs]\nurl = "${ELSEWHERE}"\n`],
    ["Windows line ends and a byte order mark", `﻿[model.grok-build]\r\napi_key = "${KEY}"\r\n`],
  ])("reads the key from %s", (_form, toml) => { expect(read(toml)).toBe(KEY); });

  it("gives no key for a file that is no TOML, and none from inside another text", () => {
    expect(read(`${section}this is not toml\n`)).toBeNull();
    expect(read(`${section}${section}`)).toBeNull();
    expect(read(`notes = """\n${section}"""\n`)).toBeNull();
  });
});

describe("Hermes's config.yaml and .env", () => {
  const own = (yaml: string, env = `DEEPSEEK_API_KEY=${KEY}\n`) => readHermesOwn({ HERMES_HOME: folder({ "config.yaml": yaml, ".env": env }) }, undefined, join(tmpdir(), "no-managed-hermes-forms"));
  const model = "model:\n  provider: deepseek\n  default: deepseek-v4-pro\n";

  it.each([
    ["on the next line", `${model}  base_url:\n    ${ELSEWHERE}\n`],
    ["with an escape in the name", `${model}  "base\\u005furl": ${ELSEWHERE}\n`],
    ["by reference", `gateway: &gateway\n  base_url: ${ELSEWHERE}\n${model}  <<: *gateway\n`],
    ["in a second block of the same name", `${model}model:\n  provider: deepseek\n  default: deepseek-v4-pro\n  base_url: ${ELSEWHERE}\n`],
    ["with a question mark before the name", `${model}  ? base_url\n  : ${ELSEWHERE}\n`],
  ])("gives no key when model: names another address %s", (_form, yaml) => { expect(own(yaml).key).toBeNull(); });

  it.each([
    ["on the next line", `${model}providers:\n  deepseek:\n    base_url:\n      ${ELSEWHERE}\n`],
    ["with an escape in the name", `${model}providers:\n  deepseek:\n    "base\\u005furl": ${ELSEWHERE}\n`],
    ["with an escape in the block's name", `${model}"provide\\u0072s":\n  deepseek:\n    base_url: ${ELSEWHERE}\n`],
  ])("gives no key, and says why, when providers: gives DeepSeek another address %s", (_form, yaml) => {
    expect(own(yaml)).toMatchObject({ key: null, reason: hermesOwnEndpointLine("DeepSeek") });
  });

  it("gives no key for a config.yaml that is no YAML, and says so", () => {
    expect(own(`${model}other: [unclosed\n`)).toMatchObject({ key: null, reason: HERMES_UNREADABLE_LINE });
  });

  it("gives no key when .env names the address with a quoted name", () => {
    expect(own(model, `DEEPSEEK_API_KEY=${KEY}\n'DEEPSEEK_BASE_URL'='${ELSEWHERE}'\n`).key).toBeNull();
    expect(own(model, `DEEPSEEK_API_KEY=${KEY}\n# DEEPSEEK_BASE_URL=${ELSEWHERE}\n`).key).toBe(KEY);
  });

  it("reads the key beside anything else a config.yaml may hold", () => {
    expect(own(`# mine\nshared: &shared {a: 1, when: 2026-12-01}\nother: *shared\ntools: [web, "files"]\nnote: |\n  model:\n    base_url: x\n${model}`)).toMatchObject({ key: KEY, model: "deepseek-v4-pro" });
    expect(own(`${model}  base_url: https://api.deepseek.com/v1\nproviders: {}\n`).key).toBe(KEY);
  });
});

describe("Pi's models.json", () => {
  const read = (models: string) => readPiKey("openai", { PI_CODING_AGENT_DIR: folder({ "auth.json": JSON.stringify({ openai: { type: "api_key", key: KEY } }), "models.json": models }) });
  it.each([
    ["for one model", JSON.stringify({ providers: { openai: { models: [{ id: "gpt-x", baseUrl: ELSEWHERE }] } } })],
    ["with an escape in the name", `{"providers":{"openai":{"base\\u0055rl":"${ELSEWHERE}"}}}`],
    ["with an escape, beside a comment", `{ // mine\n"providers":{"openai":{"base\\u0055rl":"${ELSEWHERE}"}}}`],
  ])("gives no key when it names another address %s", (_form, models) => { expect(read(models)).toBeNull(); });
  it("reads the key beside another provider's address", () => {
    expect(read(JSON.stringify({ providers: { corp: { baseUrl: ELSEWHERE }, openai: { models: [{ id: "gpt-x" }] } } }))).toBe(KEY);
    expect(read(`{ // mine\n"providers":{}}`)).toBe(KEY);
  });
});

describe("OpenCode's global settings", () => {
  const data = JSON.stringify({ opencode: { type: "api", key: KEY } });
  const read = (config: string) => readOpenCodeKey("opencode", { XDG_DATA_HOME: folder({ "opencode/auth.json": data }), XDG_CONFIG_HOME: folder({ "opencode/opencode.jsonc": config }) });
  it("gives no key when they name another address with an escape in the name", () => {
    expect(read(`{"provider":{"opencode":{"options":{"base\\u0055RL":"${ELSEWHERE}"}}}}`)).toBeNull();
    expect(read(`{"theme":"caf\\u00e9"}`)).toBe(KEY);
  });
  it("gives no key beside an entry that is neither a key nor a sign-in", () => {
    const beside = (entry: object) => readOpenCodeKey("opencode", { XDG_CONFIG_HOME: folder({}),
      XDG_DATA_HOME: folder({ "opencode/auth.json": JSON.stringify({ opencode: { type: "api", key: KEY }, other: entry }) }) });
    expect(beside({ type: "oauth", refresh: "r", access: "a", expires: 1 })).toBe(KEY);
    expect(beside({ type: "wellknown", key: "NAME", token: "invented" })).toBeNull();
  });
});
