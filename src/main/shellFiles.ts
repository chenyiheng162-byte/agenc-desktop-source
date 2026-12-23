import type { Session } from "electron";

/**
 * The window's page is a file, and for such a page every file on the computer counts as its own site: the policy's 'self' and a
 * script's requests reach all of them. Only what lies beside the page answers it. Since Electron 45 a file this process asks
 * Chromium for (net.fetch) passes here too, so it reads such files itself (mediaProtocol.ts).
 * Electron keeps one such listener for a session: the app's own session has no other.
 */
export function keepPageToItsFolder(session: Pick<Session, "webRequest">, pageUrl: string): void {
  const own = new URL(".", pageUrl).href;
  session.webRequest.onBeforeRequest({ urls: ["file:///*"] }, (details, answer) => {
    answer({ cancel: details.url.startsWith("file:") && !details.url.startsWith(own) });
  });
}
