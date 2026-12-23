/**
 * Electron 33's safeStorage on a Mac, as its source reads (electron_browser_main_parts.cc,
 * electron_api_safe_storage.cc, and Chromium 130's keychain_password_mac.mm and os_crypt_mac.mm):
 *
 * - The app's own files load first. Only after that does the keychain entry get the app's name.
 * - The first use in a run, `isEncryptionAvailable` included, takes the entry's password, or makes the entry
 *   with a new one, and that fixes the key for the whole run. A refused entry leaves the run without a key.
 * - Sealed text is "v10" and AES-128-CBC under a key made from that password. There is no other check, so
 *   another key ends in a padding error, or now and then in noise.
 */
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";

/** The entry a run uses before and after Electron has named it. */
export const EARLY_ENTRY = "Chromium Safe Storage/Chromium";
export const APP_ENTRY = "AgenC Safe Storage/AgenC";

const cipherKey = (password: string): Buffer => pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
const IV = Buffer.alloc(16, " ");

export function sealWith(password: string, text: string): Buffer {
  const cipher = createCipheriv("aes-128-cbc", cipherKey(password), IV);
  return Buffer.concat([Buffer.from("v10"), cipher.update(text, "utf8"), cipher.final()]);
}

export function openWith(password: string, sealed: Buffer): string {
  const decipher = createDecipheriv("aes-128-cbc", cipherKey(password), IV);
  return Buffer.concat([decipher.update(sealed.subarray(3)), decipher.final()]).toString("utf8");
}

/** The login keychain, by "service/account". It outlives the runs of the app. */
export class MacKeychain {
  readonly entries: Map<string, string>;
  /** Entries the person does not let the app read. */
  readonly denied = new Set<string>();
  /** Every entry a run asked for, in order. */
  readonly asked: string[] = [];

  constructor(entries: Readonly<Record<string, string>> = {}) { this.entries = new Map(Object.entries(entries)); }

  /** The entry's password, made on first use. Empty when the person refuses. */
  password(entry: string): string {
    this.asked.push(entry);
    if (this.denied.has(entry)) return "";
    // Chromium takes 16 random bytes. A fixed stand-in keeps every run of a test the same.
    if (!this.entries.has(entry)) this.entries.set(entry, createHash("sha256").update(entry).digest().subarray(0, 16).toString("base64"));
    return this.entries.get(entry)!;
  }
}

/** What one run of the app gets. `named()` is the moment after the app's files have loaded. */
export function macSafeStorage(keychain: MacKeychain) {
  let entry = EARLY_ENTRY;
  let password: string | undefined;
  const key = (): string => (password ??= keychain.password(entry));
  const usable = (doing: string): void => {
    if (key() === "") throw new Error(`Error while ${doing}. Encryption is not available.`);
  };
  return {
    named(): void { entry = APP_ENTRY; },
    safeStorage: {
      isEncryptionAvailable: (): boolean => key() !== "",
      encryptString(text: string): Buffer {
        usable("encrypting");
        return text === "" ? Buffer.alloc(0) : sealWith(key(), text);
      },
      decryptString(sealed: Buffer): string {
        usable("decrypting");
        if (sealed.length === 0) return "";
        if (sealed.subarray(0, 3).toString("latin1") !== "v10") throw new Error("Ciphertext does not appear to be encrypted.");
        try { return openWith(key(), sealed); }
        catch { throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString."); }
      },
      getSelectedStorageBackend: (): string => "unknown",
    },
  };
}
