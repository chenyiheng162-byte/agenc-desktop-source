import { describe, expect, it, vi } from "vitest";
import { hostedMarketLaunch, prepareHostedMarket } from "./hostedMarketLaunch.js";

const launch = ["agenc-desktop", "--hosted-market"];
const switches = (...existing: string[]) => ({
  hasSwitch: (key: string) => existing.includes(key),
  appendSwitch: vi.fn(),
});

describe("Market on a hosted Linux desktop", () => {
  it("selects Libsecret before the first Market window on an unnamed desktop", () => {
    const cli = switches();
    expect(prepareHostedMarket(cli, "linux", launch, { DBUS_SESSION_BUS_ADDRESS: "session" })).toBe(true);
    expect(cli.appendSwitch.mock.calls).toEqual([["password-store", "gnome-libsecret"]]);
  });

  it.each(["darwin", "win32"] as const)("leaves %s unchanged", (platform) => {
    const cli = switches();
    expect(prepareHostedMarket(cli, platform, launch, {})).toBe(false);
    expect(cli.appendSwitch).not.toHaveBeenCalled();
  });

  it("does not treat a model, a filename or an option value as a native Market launch", () => {
    for (const args of [[], ["--grok-bot"], ["--agent", "grok"], ["--", "--hosted-market"], ["--hosted-market=no"]]) {
      expect(hostedMarketLaunch("linux", ["agenc-desktop", ...args])).toBe(false);
    }
  });

  it("does not open Market or select a real store for a mock profile", () => {
    const cli = switches("use-mock-keychain");
    expect(prepareHostedMarket(cli, "linux", launch, {})).toBe(false);
    expect(cli.appendSwitch).not.toHaveBeenCalled();
  });

  it("preserves explicit stores and known desktops", () => {
    const explicit = switches("password-store");
    expect(prepareHostedMarket(explicit, "linux", launch, {})).toBe(true);
    expect(explicit.appendSwitch).not.toHaveBeenCalled();
    for (const env of [{ XDG_CURRENT_DESKTOP: "KDE" }, { DESKTOP_SESSION: "gnome" },
      { GNOME_DESKTOP_SESSION_ID: "session" }, { KDE_FULL_SESSION: "true" }]) {
      const cli = switches();
      expect(prepareHostedMarket(cli, "linux", launch, env)).toBe(true);
      expect(cli.appendSwitch).not.toHaveBeenCalled();
    }
  });
});
