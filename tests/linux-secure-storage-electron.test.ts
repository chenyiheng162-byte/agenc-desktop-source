// What the Electron this app ships says of safeStorage in a Linux session without a keyring. The key stores refuse
// "basic_text" themselves (src/main/secureStorage.ts). This holds what they were written against, for the next Electron.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";

const electron = createRequire(import.meta.url)("electron") as string;
const PROGRAM = `
const { app, safeStorage } = require("electron");
app.setPath("userData", process.env.PROFILE);
app.whenReady().then(() => {
  const answer = { available: safeStorage.isEncryptionAvailable(), backend: safeStorage.getSelectedStorageBackend() };
  try { safeStorage.encryptString("invented"); answer.sealed = true; } catch { answer.sealed = false; }
  console.log("answer " + JSON.stringify(answer));
  app.quit();
});
`;

describe.skipIf(process.platform !== "linux")("Electron's safeStorage where no keyring answers", () => {
  it.each([["a terminal login", {}, "basic_text"], ["a GNOME session", { XDG_CURRENT_DESKTOP: "GNOME" }, "gnome_libsecret"]] as const)("seals nothing in %s", async (_name, session, backend) => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-no-keyring-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    mkdirSync(join(folder, "runtime"), { mode: 0o700 });
    writeFileSync(join(folder, "main.cjs"), PROGRAM);
    // An environment of its own: no session bus, so not this computer's keyring either.
    const { stdout } = await promisify(execFile)(electron, ["--no-sandbox", "--ozone-platform=headless", "--disable-gpu", join(folder, "main.cjs")], {
      timeout: 50_000, env: { PATH: "/usr/bin:/bin", HOME: folder, XDG_RUNTIME_DIR: join(folder, "runtime"), DBUS_SESSION_BUS_ADDRESS: "disabled:", PROFILE: join(folder, "profile"), ...session },
    });
    expect(JSON.parse(/^answer (.*)$/m.exec(stdout)![1]!)).toEqual({ available: false, backend, sealed: false });
  }, 60_000);
});
