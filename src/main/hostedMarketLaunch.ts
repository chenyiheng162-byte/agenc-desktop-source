import type { App } from "electron";

/** Only an explicit native launch can request Market. A model called grok,
 * a web client, or a filename following -- must never select this mode. */
export function hostedMarketLaunch(platform: NodeJS.Platform, argv: readonly string[]): boolean {
  if (platform !== "linux") return false;
  for (const arg of argv.slice(1)) {
    if (arg === "--") break;
    if (arg === "--hosted-market") return true;
  }
  return false;
}

/** A hosted Linux desktop may have Secret Service but no desktop family.
 * Select the native backend before Electron initializes it. The wallet
 * still checks availability and rejects basic_text at the point of use. */
export function prepareHostedMarket(
  commandLine: Pick<App["commandLine"], "hasSwitch" | "appendSwitch">,
  platform: NodeJS.Platform,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): boolean {
  if (!hostedMarketLaunch(platform, argv) || commandLine.hasSwitch("use-mock-keychain")) return false;
  if (!commandLine.hasSwitch("password-store") &&
      !env.XDG_CURRENT_DESKTOP?.trim() && !env.DESKTOP_SESSION?.trim() &&
      !env.KDE_FULL_SESSION?.trim() && !env.GNOME_DESKTOP_SESSION_ID?.trim()) {
    commandLine.appendSwitch("password-store", "gnome-libsecret");
  }
  return true;
}
