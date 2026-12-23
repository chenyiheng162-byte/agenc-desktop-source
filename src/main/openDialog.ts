/**
 * Open dialogs that start in the folder the person last chose something in.
 * Since Electron 43 a dialog given no folder starts in Downloads every time,
 * and the system no longer remembers the last one, so it is kept here.
 */
import { app, dialog, type BrowserWindow, type OpenDialogOptions, type OpenDialogReturnValue } from "electron";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

let folder: string | undefined;

export async function openDialog(owner: BrowserWindow | null, options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  const file = join(app.getPath("userData"), "last-folder");
  if (folder === undefined) {
    try { folder = readFileSync(file, "utf8"); } catch { folder = ""; }
  }
  const from: OpenDialogOptions = folder === "" ? options : { ...options, defaultPath: folder };
  const result = await (owner === null ? dialog.showOpenDialog(from) : dialog.showOpenDialog(owner, from));
  const chosen = result.filePaths[0];
  if (!result.canceled && chosen !== undefined) {
    folder = dirname(chosen);
    await writeFile(file, folder, { mode: 0o600 }).catch(() => {});
  }
  return result;
}
