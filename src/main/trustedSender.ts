import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from "electron";
import { pathToFileURL } from "node:url";

/** Says whether the call comes from the expected document in the shell's main frame. */
export type TrustedConnectionsSender = (event: IpcMainInvokeEvent) => boolean;

export function shellDocumentUrl(isPackaged: boolean, bundledFile: string, devUrl?: string): string {
  return !isPackaged && devUrl ? new URL(devUrl).href : pathToFileURL(bundledFile).href;
}

export function trustedShellSender(getWindow: () => BrowserWindow | null, expectedUrl: string): TrustedConnectionsSender {
  return event => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.sender.isDestroyed()) return false;
    const frame = event.senderFrame;
    return frame !== null && frame === window.webContents.mainFrame && frame.url === expectedUrl;
  };
}

const withoutFragment = (address: string): string => address.split("#", 1)[0]!;

/**
 * One check in front of every handler of the app: a request is answered only when it comes from the shell document, in the main
 * window's main frame. Called once, before the first `ipcMain.handle`, so a handler registered later is behind it too. Doors with
 * a check of their own keep it. A fragment (`#...`) is no other document: a stray one must not silence the whole window here.
 */
export function guardShellRequests(ipc: Pick<IpcMain, "handle">, getWindow: () => BrowserWindow | null, expectedUrl: string): void {
  const fromShell = (event: IpcMainInvokeEvent): boolean => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.sender.isDestroyed()) return false;
    const frame = event.senderFrame;
    return frame !== null && frame === window.webContents.mainFrame && withoutFragment(frame.url) === withoutFragment(expectedUrl);
  };
  const handle = ipc.handle.bind(ipc);
  ipc.handle = (channel, listener) => handle(channel, (event, ...args) => {
    if (!fromShell(event)) throw new Error("This request is only answered in AgenC Desktop's own window.");
    return listener(event, ...args);
  });
}
