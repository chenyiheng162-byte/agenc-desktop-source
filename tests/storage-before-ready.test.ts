// On a Mac the first use of Electron's safeStorage in a run fixes the key for the whole run, and before the app is
// ready that is the key of another keychain entry (helpers/mac-storage.ts). 0.1.18 to 0.1.38 asked while the app's
// files loaded, whenever an agent was chosen for paid jobs: the wallet and the saved keys then did not open, and a
// choice of Claude Code or Codex was deleted as if it were an old pasted token (issue 56).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anything, macElectron, newProfile, startApp, type AppRun } from "./helpers/mac-app.js";
import { APP_ENTRY, EARLY_ENTRY, MacKeychain } from "./helpers/mac-storage.js";

const profiles: string[] = [];
const profile = (): string => { const made = newProfile(); profiles.push(made); return made; };
afterEach(() => {
  vi.doUnmock("electron");
  vi.resetModules();
  vi.unstubAllEnvs();
  for (const made of profiles.splice(0)) rmSync(made, { recursive: true, force: true });
});

const login = { subject: "d3d9b469-ac50-459c-9423-e57d06382725", access: "invented-access-token-0001", expires: Date.now() + 3_600_000 };
const dshKey = "invented-dsh-key-0001";

/** Choose the agent for paid jobs in this run, as Settings saves it. */
async function choose(run: AppRun, folder: string, agent: "claude-code" | "codex-plan" | "dsh" | "grok"): Promise<void> {
  const { paidAgentStore } = await import("../src/main/market/paidAgent.js");
  const { marketJobRoomsDir } = await import("../src/main/market/marketRooms.js");
  const same = { current: async () => login, renew: async () => login };
  const store = paidAgentStore(marketJobRoomsDir(folder), run.storage, { claude: same, codex: same } as never, { dsh: () => dshKey });
  if (agent === "dsh") await store.saveOwn("dsh", dshKey);
  else if (agent === "grok") await store.save("grok", "invented-grok-key-0001");
  else await store.saveHost(agent, login);
}

describe("Electron's safeStorage", () => {
  it("is named by one file of the app only", () => {
    const root = resolve(import.meta.dirname, "..");
    const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      return entry.isDirectory() ? files(path) : /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(path) && !/\.test\.|\.d\.[mc]?ts$/.test(path) ? [path] : [];
    });
    const named = files(join(root, "src")).filter((path) => {
      const text = readFileSync(path, "utf8");
      if (!text.includes("safeStorage")) return false;
      // Comments may speak of it. A name or a quoted name in the code is a use.
      let found = false;
      const look = (node: ts.Node): void => {
        if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "safeStorage") found = true;
        ts.forEachChild(node, look);
      };
      look(ts.createSourceFile(path, text, ts.ScriptTarget.Latest));
      return found;
    });
    expect(named.map((path) => relative(root, path).replaceAll("\\", "/"))).toEqual(["src/main/secureStorage.ts"]);
  });

  it("is not asked before the app is ready", async () => {
    const keychain = new MacKeychain(), electron = macElectron(profile(), keychain);
    vi.resetModules();
    vi.doMock("electron", () => electron.module);
    const { secureStorage } = await import("../src/main/secureStorage.js");
    expect(secureStorage.isEncryptionAvailable()).toBe(false);
    expect(() => secureStorage.encryptString("invented")).toThrow(/before the app was ready/);
    expect(() => secureStorage.decryptString(Buffer.from("v10"))).toThrow(/before the app was ready/);
    expect(keychain.asked).toEqual([]);
    await electron.ready();
    expect(secureStorage.decryptString(secureStorage.encryptString("invented"))).toBe("invented");
    expect(keychain.asked).toEqual([APP_ENTRY]);
  });

  it("is left alone while the app's files load, whatever the profile holds", async () => {
    const folder = profile();
    const sealed = Buffer.from("v10 sealed by an earlier start").toString("base64");
    mkdirSync(join(folder, "wallet", "mainnet"), { recursive: true });
    mkdirSync(join(folder, "market-jobs", ".paid-room-logins"), { recursive: true, mode: 0o700 });
    const slot = (agent: string) => JSON.stringify({ agent, sealed, version: "a".repeat(64), tag: "b".repeat(64) });
    writeFileSync(join(folder, "provider-keys.json"), JSON.stringify({ DEEPSEEK_API_KEY: sealed, OPENAI_API_KEY: "macos-keychain:v1" }));
    writeFileSync(join(folder, "wallet", "unlock.json"), JSON.stringify({ sealed }));
    writeFileSync(join(folder, "wallet", "connection.json"), JSON.stringify({ version: 1, host: "rpc.test", sealed }));
    writeFileSync(join(folder, "wallet", "mainnet", "vault.json"), "{}");
    writeFileSync(join(folder, "market-jobs", ".paid-room-logins", "grok"), slot("grok"));
    writeFileSync(join(folder, "market-jobs", ".paid-agent.json"), slot("claude-code"));
    const keychain = new MacKeychain();
    const electron = macElectron(folder, keychain);
    vi.stubEnv("HOME", join(folder, "home"));
    vi.stubEnv("SHELL", "/bin/sh");
    vi.resetModules();
    vi.doMock("../build/icon.png?asset", () => ({ default: "icon.png" }));
    vi.doMock("../build/icon-light.png?asset", () => ({ default: "icon-light.png" }));
    vi.doMock("electron", () => Object.assign(Object.fromEntries(["BrowserWindow", "Menu", "MenuItem", "Notification", "WebContentsView", "View",
      "clipboard", "desktopCapturer", "dialog", "globalShortcut", "ipcMain", "nativeImage", "nativeTheme", "net", "powerMonitor", "powerSaveBlocker",
      "protocol", "screen", "session", "shell", "systemPreferences", "webContents"].map((name) => [name, anything])), electron.module));
    // The app's real entry. Electron stays unready, so only what runs while the files load runs here.
    await import("../src/main/index.js");
    await new Promise((done) => setTimeout(done, 50));
    expect(keychain.asked).toEqual([]);
  }, 60_000);
});

describe("starts of the app on a Mac with an agent chosen for paid jobs", () => {
  it.each(["claude-code", "codex-plan", "dsh", "grok"] as const)("keeps %s chosen, and opens the wallet in every start", async (agent) => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    run.keystore.setProviderKey("DEEPSEEK_API_KEY", "invented-provider-key-0001");
    await choose(run, folder, agent);
    await run.quit();
    for (const start of ["second", "third"]) {
      run = await startApp(folder, keychain);
      expect.soft(run.host.earningState().paidAgent?.choice, start).toBe(agent);
      expect.soft(run.host.earningState().paidAgent?.refused, start).toBe(false);
      expect.soft(await run.openWallet(), start).toBe("opened");
      expect.soft(run.keystore.decryptProviderKeys(), start).toEqual({ DEEPSEEK_API_KEY: "invented-provider-key-0001" });
      await run.quit();
    }
    expect([...keychain.entries.keys()]).toEqual([APP_ENTRY]);
  }, 60_000);

  it("opens in the next start what a start with dsh chosen saved", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await startApp(folder, keychain);
    await choose(run, folder, "dsh");
    await run.quit();
    run = await startApp(folder, keychain);
    const connection = await import("../src/main/market/marketConnection.js");
    run.keystore.setProviderKey("DEEPSEEK_API_KEY", "invented-provider-key-0002");
    connection.saveConnection({ userDataPath: folder, sealer: run.storage }, "https://rpc.test/?api-key=invented-0001");
    expect(await run.host.setPaidAgent("core", undefined)).toMatchObject({ ok: true });
    await run.quit();
    run = await startApp(folder, keychain);
    expect.soft(run.keystore.decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: "invented-provider-key-0002" });
    expect.soft(run.storage.isEncryptionAvailable()).toBe(true);
    const { loadSavedConnection } = await import("../src/main/market/marketConnection.js");
    expect(loadSavedConnection({ userDataPath: folder, sealer: run.storage })).toBe("https://rpc.test/?api-key=invented-0001");
    await run.quit();
    expect(keychain.asked).not.toContain(EARLY_ENTRY);
  }, 60_000);

  it.each(["claude-code", "codex-plan"] as const)("opens a wallet made in the second start, after %s was chosen in the first", async (agent) => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await startApp(folder, keychain);
    await choose(run, folder, agent);
    await run.quit();
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await run.quit();
    for (const start of ["third", "fourth"]) {
      run = await startApp(folder, keychain);
      expect(await run.openWallet(), start).toBe("opened");
      await run.quit();
    }
  }, 60_000);
});
