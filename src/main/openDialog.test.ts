import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow, OpenDialogOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ userData: "", showOpenDialog: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => electron.userData },
  dialog: { showOpenDialog: electron.showOpenDialog },
}));

const PROJECT: OpenDialogOptions = { properties: ["openDirectory"], title: "Choose a folder" };

/** The app as it starts: nothing remembered but what is on the disk. */
async function start() {
  vi.resetModules();
  return (await import("./openDialog.js")).openDialog;
}

beforeEach(() => {
  electron.userData = mkdtempSync(join(tmpdir(), "open-dialog-"));
  electron.showOpenDialog.mockReset();
});
afterEach(() => rmSync(electron.userData, { recursive: true, force: true }));

describe("open dialogs", () => {
  it("start in the folder the person last chose something in, also after a restart", async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["/home/person/code/first"] });
    const openDialog = await start();
    await openDialog(null, PROJECT);
    await openDialog(null, { properties: ["openFile"] });
    const again = await start();
    await again(null, PROJECT);
    expect(electron.showOpenDialog.mock.calls).toEqual([
      [PROJECT],
      [{ properties: ["openFile"], defaultPath: "/home/person/code" }],
      [{ ...PROJECT, defaultPath: "/home/person/code" }],
    ]);
  });

  it("keep that folder when the person closes one without choosing", async () => {
    const openDialog = await start();
    electron.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ["/home/person/code/first"] });
    await openDialog(null, PROJECT);
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await openDialog(null, PROJECT)).toEqual({ canceled: true, filePaths: [] });
    await openDialog(null, PROJECT);
    expect(electron.showOpenDialog).toHaveBeenLastCalledWith({ ...PROJECT, defaultPath: "/home/person/code" });
  });

  it("belong to the window that asked, and still answer when the folder cannot be kept", async () => {
    const openDialog = await start();
    const window = {} as BrowserWindow;
    const chosen = { canceled: false, filePaths: ["/home/person/code/first"] };
    electron.userData = join(electron.userData, "gone");
    electron.showOpenDialog.mockResolvedValue(chosen);
    expect(await openDialog(window, PROJECT)).toEqual(chosen);
    expect(electron.showOpenDialog).toHaveBeenCalledWith(window, PROJECT);
  });
});
