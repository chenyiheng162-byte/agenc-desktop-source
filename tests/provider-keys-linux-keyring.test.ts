// Saved provider keys on Linux: sealed by Electron in a desktop session it knows, items of the desktop keyring in any
// other session, and refused with what to do where there is neither. The stand-in for Electron answers as 33.4.11 does
// (tests/linux-secure-storage-electron.test.ts asks the program itself), the one for the keyring as secret-tool does.
import { act, createElement, type ComponentType } from "react";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const computer = vi.hoisted(() => ({
  profile: "",
  /** "desktop": Electron has its keyring. "terminal": it knows no desktop. "obscured": the same, but it says yes to obscuring. */
  session: "terminal" as "desktop" | "terminal" | "obscured",
  tool: true,
  bus: true,
  locked: false,
  items: new Map<string, string>(),
  labels: [] as string[],
  asked: 0,
}));
vi.mock("electron", () => ({
  app: { isPackaged: false, isReady: () => true, getPath: () => computer.profile, getVersion: () => "test" },
  shell: {},
  safeStorage: {
    isEncryptionAvailable: () => computer.session !== "terminal",
    getSelectedStorageBackend: () => (computer.session === "desktop" ? "gnome_libsecret" : "basic_text"),
    encryptString: (value: string) => {
      if (computer.session === "terminal") throw new Error("Encryption is not available.");
      return Buffer.from(`${computer.session === "desktop" ? "v11" : "v10"}${value}`);
    },
    decryptString: (value: Buffer) => {
      if (computer.session === "terminal") throw new Error("Decryption is not available.");
      return value.toString().slice(3);
    },
  },
}));
vi.mock("../src/main/linuxKeyring.js", async (original) => {
  const actual = await original<typeof import("../src/main/linuxKeyring.js")>();
  const nothing = { status: 1, stdout: "", stderr: "" };
  const run = (args: readonly string[], input?: string) => {
    const [verb, ...rest] = args;
    const attributes = rest.filter((part) => !part.startsWith("--")).join(" ");
    if (verb === "search") return { status: 0, stdout: computer.items.has(attributes) ? "[/1]\n" : "", stderr: "" };
    // Each of these puts up the keyring's password question while it is locked. Nobody answers it here.
    computer.asked += 1;
    if (computer.locked) return verb === "store" ? { ...nothing, stderr: "secret-tool: Cannot create an item in a locked collection" } : nothing;
    if (verb === "store") { computer.items.set(attributes, input ?? ""); computer.labels.push(args.find((part) => part.startsWith("--label="))!.slice(8)); }
    else if (verb === "lookup") return computer.items.has(attributes) ? { status: 0, stdout: computer.items.get(attributes)!, stderr: "" } : nothing;
    else if (!computer.items.delete(attributes)) return nothing;
    return { status: 0, stdout: "", stderr: "" };
  };
  return {
    ...actual,
    linuxKeyringAvailable: () => process.platform === "linux" && computer.tool && computer.bus,
    secretToolPath: () => (computer.tool ? "/usr/bin/secret-tool" : null),
    LinuxKeyring: class extends actual.LinuxKeyring { constructor(label: string) { super(label, run); } },
  };
});
vi.mock("../src/main/macosKeychain.js", () => ({ macosKeychain: { get: () => { throw new Error("not here"); } } }));
import { agencSpawnEnv } from "../src/main/daemon/cli.js";
import { decryptProviderKeys, deleteProviderKey, getProviderKey, listProviderKeys, lockedKeyHints, lockedProviderKeys, macosKeychainServiceForUserData, setProviderKey } from "../src/main/keystore.js";
import { LockedKeyNotice } from "../src/renderer/src/components/LockedKeyNotice.js";
import { ModelChoice } from "../src/renderer/src/components/ModelChoice.js";
import { SecretPrompt } from "../src/renderer/src/components/SettingsView.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent } from "./helpers/mini-dom.js";

const KEY = "invented-key-0001";
const file = (): string => join(computer.profile, "provider-keys.json");
const rows = (): Record<string, string> => JSON.parse(readFileSync(file(), "utf8")) as Record<string, string>;
const item = (name: string): string => `service ${macosKeychainServiceForUserData(computer.profile)} account ${name}`;

beforeEach(() => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  Object.assign(computer, { profile: mkdtempSync(join(tmpdir(), "agenc-linux-keys-")), session: "terminal", tool: true, bus: true, locked: false, asked: 0 });
  computer.items.clear();
  computer.labels.length = 0;
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(computer.profile, { recursive: true, force: true }); });

describe("a provider key saved in a session Electron does not take for a desktop", () => {
  it("is an item of the keyring, and the file says only where it is", () => {
    setProviderKey("DEEPSEEK_API_KEY", KEY);
    expect(rows()).toEqual({ DEEPSEEK_API_KEY: "linux-keyring:v1" });
    expect([...computer.items]).toEqual([[item("DEEPSEEK_API_KEY"), KEY]]);
    expect(computer.labels).toEqual(["AgenC provider key DEEPSEEK_API_KEY"]);
    expect(getProviderKey("DEEPSEEK_API_KEY")).toBe(KEY);
    expect(agencSpawnEnv().DEEPSEEK_API_KEY).toBe(KEY);
    // A desktop session reads it too, and a new key goes to the same item.
    computer.session = "desktop";
    expect(decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: KEY });
    setProviderKey("DEEPSEEK_API_KEY", "invented-key-0002");
    expect([...computer.items.values()]).toEqual(["invented-key-0002"]);
    deleteProviderKey("DEEPSEEK_API_KEY");
    expect(computer.items.size).toBe(0);
    expect(listProviderKeys()).toEqual([]);
  });

  it("takes the place of one a desktop session sealed, which does not open there", () => {
    computer.session = "desktop";
    setProviderKey("DEEPSEEK_API_KEY", KEY);
    setProviderKey("XAI_API_KEY", KEY);
    computer.session = "terminal";
    expect(decryptProviderKeys()).toEqual({});
    expect(lockedProviderKeys()).toEqual(["DEEPSEEK_API_KEY", "XAI_API_KEY"]);
    // Saving it again works, so the card says so.
    expect(lockedKeyHints(lockedProviderKeys())).toEqual({});
    setProviderKey("DEEPSEEK_API_KEY", KEY);
    expect(decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: KEY });
    computer.session = "desktop";
    expect(decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: KEY, XAI_API_KEY: KEY });
  });

  it.each([
    ["no secret-tool", { tool: false }, "Install libsecret-tools"],
    ["no session bus", { bus: false }, "Start or unlock your keyring (GNOME Keyring, KWallet or KeePassXC)"],
    ["a keyring that stays locked", { locked: true }, "Start or unlock your keyring (GNOME Keyring, KWallet or KeePassXC)"],
  ] as const)("is refused with what to do first when there is %s", (_name, state, first) => {
    Object.assign(computer, state);
    expect(() => setProviderKey("DEEPSEEK_API_KEY", KEY)).toThrow(`${first}, then save the key again.`);
    expect(existsSync(file())).toBe(false);
    expect(computer.items.size).toBe(0);
  });

  it("is refused where Electron would only obscure it, also when Electron says yes", () => {
    Object.assign(computer, { session: "obscured", bus: false });
    expect(() => setProviderKey("DEEPSEEK_API_KEY", KEY)).toThrow("then save the key again.");
    expect(existsSync(file())).toBe(false);
    computer.bus = true;
    setProviderKey("DEEPSEEK_API_KEY", KEY);
    expect(rows()).toEqual({ DEEPSEEK_API_KEY: "linux-keyring:v1" });
  });

  it("waits for the keyring in a desktop session too, while a key sealed there can be saved again", () => {
    setProviderKey("DEEPSEEK_API_KEY", KEY);
    // Sealed with another key, it opens to noise.
    writeFileSync(file(), JSON.stringify({ ...rows(), XAI_API_KEY: Buffer.from("v11\u0001\u0002").toString("base64") }));
    Object.assign(computer, { session: "desktop", tool: false });
    const locked = lockedProviderKeys();
    expect(locked).toEqual(["DEEPSEEK_API_KEY", "XAI_API_KEY"]);
    expect(lockedKeyHints(locked)).toEqual({ DEEPSEEK_API_KEY: "Install libsecret-tools, then open AgenC again." });
    expect(() => setProviderKey("DEEPSEEK_API_KEY", KEY)).toThrow("Install libsecret-tools, then save the key again.");
    setProviderKey("XAI_API_KEY", KEY);
    expect(decryptProviderKeys()).toEqual({ XAI_API_KEY: KEY });
  });

  it("is refused with a line break in it, which no saved key opens with", () => {
    expect(() => setProviderKey("DEEPSEEK_API_KEY", "invented-\nkey")).toThrow("The key has a line break in it.");
    expect(computer.asked).toBe(0);
  });
});

describe("a keyring that is locked when the keys are read", () => {
  beforeEach(() => {
    for (const name of ["DEEPSEEK_API_KEY", "XAI_API_KEY", "OPENAI_API_KEY"]) setProviderKey(name, KEY);
    Object.assign(computer, { locked: true, asked: 0 });
  });

  it("is asked once, and again only when the person looks at their keys", () => {
    for (let read = 0; read < 3; read += 1) expect(decryptProviderKeys()).toEqual({});
    expect(computer.asked).toBe(1);
    expect(() => getProviderKey("XAI_API_KEY")).toThrow("does not open. Nothing was deleted.");
    expect(computer.asked).toBe(1);
    expect(lockedProviderKeys()).toEqual(["DEEPSEEK_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY"]);
    const hint = "Start or unlock your keyring (GNOME Keyring, KWallet or KeePassXC), then open AgenC again.";
    expect(lockedKeyHints(["OPENAI_API_KEY", "XAI_API_KEY"])).toEqual({ OPENAI_API_KEY: hint, XAI_API_KEY: hint });
    expect(computer.asked).toBe(2);
    computer.locked = false;
    expect(lockedProviderKeys()).toEqual([]);
    expect(Object.keys(decryptProviderKeys())).toHaveLength(3);
  });

  it("keeps a key whose item it cannot remove", () => {
    expect(() => deleteProviderKey("XAI_API_KEY")).toThrow("Start or unlock your keyring (GNOME Keyring, KWallet or KeePassXC), then remove the key again.");
    expect(listProviderKeys()).toContain("XAI_API_KEY");
    expect(computer.items.has(item("XAI_API_KEY"))).toBe(true);
    // Nor does the next chat ask again right after the person said no.
    computer.asked = 0;
    expect(decryptProviderKeys()).toEqual({});
    expect(computer.asked).toBe(0);
  });
});

describe("what the person reads", () => {
  const LINE = "Install libsecret-tools, then save the key again.";
  const refused = async (): Promise<void> => { throw new Error(`Error invoking remote method 'agenc:setProviderKey': Error: ${LINE}`); };
  async function mount<P extends object>(component: ComponentType<P>, props: P, agenc: object = {}) {
    const dom = installMiniDom();
    vi.stubGlobal("HTMLElement", MiniElement);
    Object.assign(dom.window, { agenc });
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => { root.render(createElement(component, props)); });
    return { dom, text: () => dom.document.body.textContent, press: (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); }), close: () => act(async () => root.unmount()) };
  }

  const type = (view: Awaited<ReturnType<typeof mount>>, words: string) => act(async () => {
    const input = view.dom.document.querySelector("input")!;
    (input as unknown as { value: string }).value = words;
    input.dispatchEvent(new MiniEvent("input"));
  });

  it("is the sentence alone in the key dialog", async () => {
    const view = await mount(SecretPrompt, { title: "DeepSeek API key", desc: "", placeholder: "", saveLabel: "Save", onSave: refused, onClose: () => {} });
    await type(view, KEY);
    await view.press("Save");
    expect(view.text()).toContain(LINE);
    expect(view.text()).not.toContain("Error");
    await view.close();
  });

  it("is the sentence when a new chat's model is chosen by key", async () => {
    const none = { agents: [], agentsLoading: false, localModels: null, onRefreshLocal: () => {}, status: [], connectedModels: [], onPick: () => {}, onCloudModel: async () => "", onClose: () => {}, routine: false, session: false, needsModel: false };
    // The small DOM here has no modal dialogs.
    Object.assign(MiniElement.prototype, { showModal() {}, close() {} });
    const view = await mount(ModelChoice, none, { setProviderKey: refused, onGrokOauthProgress: () => () => {} });
    await act(async () => { [...view.dom.document.querySelectorAll("button")].find((button) => button.textContent.startsWith("Add an API key"))!.dispatchEvent(new MiniEvent("click")); });
    await view.press("DeepSeek");
    await type(view, KEY);
    await act(async () => { view.dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
    expect(view.text()).toContain(LINE);
    expect(view.text()).not.toContain("Could not set up this provider");
    await view.close();
  });

  it("is the sentence on the card of a key that does not open", async () => {
    const locked = { names: ["DEEPSEEK_API_KEY", "XAI_API_KEY"], earlierKey: false, hints: { DEEPSEEK_API_KEY: "Install libsecret-tools, then open AgenC again." } };
    const card = async (name: string): Promise<string> => {
      const view = await mount(LockedKeyNotice, { name, locked, onOpened: async () => [] });
      const text = view.text();
      await view.close();
      return text;
    };
    expect(await card("DEEPSEEK_API_KEY")).toBe("The saved key does not open. Nothing was deleted. Install libsecret-tools, then open AgenC again.");
    expect(await card("XAI_API_KEY")).toBe("The saved key does not open. Nothing was deleted. You can save the key again with Update key.");
  });
});
