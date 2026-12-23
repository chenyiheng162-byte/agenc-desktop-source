/**
 * Electron's safeStorage, and the only file that names it (tests/storage-before-ready.test.ts).
 *
 * On a Mac the first use in a run fixes the key for the whole run, and asking whether encryption is available is such
 * a use. Electron gives the keychain entry its name, "AgenC Safe Storage", only after this app's files have loaded.
 * Asked earlier it takes the entry "Chromium Safe Storage", or makes one: nothing saved before opens in that run, and
 * what the run saves opens in no ordinary one. 0.1.18 to 0.1.38 did that at every start with an agent chosen for paid
 * jobs (issue 56). So until the app is ready there is no secure storage, on any system, and Electron is not asked.
 *
 * On Linux Electron picks a keyring by the kind of desktop session. Where it knows none (a terminal login, a bare window
 * manager) the backend is "basic_text", which only obscures a value with a password anyone can look up. Electron 33 then
 * says that encryption is not available, as long as nobody asks it to use plain text. That is Electron's to change, so
 * this backend never counts as secure storage here, whatever Electron says. Such a session has the keyring itself
 * (linuxKeyring.ts).
 */
import { app, safeStorage } from "electron";

function whenReady<T>(use: () => T): T {
  if (!app.isReady()) throw new Error("Secure storage was used before the app was ready");
  return use();
}

export const secureStorage = {
  isEncryptionAvailable: (): boolean => app.isReady() && safeStorage.isEncryptionAvailable() &&
    !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"),
  encryptString: (value: string): Buffer => whenReady(() => safeStorage.encryptString(value)),
  decryptString: (value: Buffer): string => whenReady(() => safeStorage.decryptString(value)),
};
