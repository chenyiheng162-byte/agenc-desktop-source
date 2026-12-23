import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { captureLaunchSnapshot, LAUNCH_SNAPSHOT, refusedSwitch, rejectsDebugLaunch, runsUnderAnotherName } from "../src/main/launchSnapshot.js";

describe("launch snapshot", () => {
  it("keeps the command line, environment and folder as they were at startup", () => {
    const env: NodeJS.ProcessEnv = { AGENC_HOME: "/tmp/lab home", PATH: "/usr/bin", UNSET: undefined };
    const argv = ["/Applications/AgenC.app/Contents/MacOS/AgenC", "--user-data-dir=/tmp/profile", "--use-mock-keychain"];
    const snapshot = captureLaunchSnapshot(argv, env, () => "/Users/me/work");
    // Later changes to the live process do not reach it.
    env.AGENC_HOME = "/somewhere/else";
    env.DNT_ELECTRON_DISABLE_SECURITY_WARNINGS = "1";
    argv.push("--added-later");
    expect(snapshot).toEqual({ argv: argv.slice(0, 3), env: { AGENC_HOME: "/tmp/lab home", PATH: "/usr/bin" }, cwd: "/Users/me/work" });
    expect(Object.isFrozen(snapshot.env)).toBe(true);
    expect(Object.isFrozen(snapshot.argv)).toBe(true);
  });

  it("leaves out what Electron adds to every main process itself", () => {
    const snapshot = captureLaunchSnapshot(["/Applications/AgenC.app/Contents/MacOS/AgenC"],
      { HOME: "/Users/me", ORIGINAL_XDG_CURRENT_DESKTOP: "undefined" }, () => "/");
    expect(snapshot.env).toEqual({ HOME: "/Users/me" });
  });

  it("refuses packaged startup with a debug switch in argv or Chromium", () => {
    for (const arg of ["--remote-debugging-port=0", "-remote-debugging-address=x", "/remote-debugging-pipe"]) {
      expect(rejectsDebugLaunch(true, [arg], () => false)).toBe(true);
      expect(rejectsDebugLaunch(false, [arg], () => false)).toBe(false);
    }
    expect(rejectsDebugLaunch(true, [], name => name === "remote-debugging-port")).toBe(true);
    expect(rejectsDebugLaunch(true, ["--profile=x"], () => false)).toBe(false);
  });

  it.each(["browser-subprocess-path", "gpu-launcher", "ppapi-plugin-launcher", "renderer-cmd-prefix", "utility-cmd-prefix", "zygote-cmd-prefix",
    "log-net-log", "ssl-key-log-file", "trace-startup", "load-extension"])("refuses packaged startup with --%s, and names it", name => {
    expect(refusedSwitch(true, [`--${name}=/x`], asked => asked === name)).toBe(name);
    expect(rejectsDebugLaunch(true, [`--${name}=/x`], asked => asked === name)).toBe(true);
    expect(refusedSwitch(false, [`--${name}=/x`], asked => asked === name)).toBeNull();
  });

  it("takes from V8's settings only more memory", () => {
    for (const flags of ["--max-old-space-size=8192", "--max_old_space_size=8192 --max-semi-space-size=64"]) {
      expect(refusedSwitch(true, [`--js-flags=${flags}`], name => name === "js-flags")).toBeNull();
    }
    for (const arg of ["--js-flags=--trace", "--js-flags=--max-old-space-size=8192 --trace", "--js-flags=--max-old-space-size=8192,--trace", "--js-flags", "-js-flags=--log"]) {
      expect(refusedSwitch(true, ["--lang=de", arg], () => false), arg).toBe("js-flags");
    }
  });

  it("starts with what people and AgenC's own starters use", () => {
    const used = ["--hosted-market", "--password-store=gnome-libsecret", "--user-data-dir=/home/ada/other", "--use-mock-keychain", "--no-sandbox",
      "--disable-setuid-sandbox", "--ozone-platform=wayland", "--disable-gpu", "--enable-logging=stderr", "--proxy-server=proxy:8080", "--lang=de", "agenc://open"];
    const names = used.map(arg => arg.replace(/^--|=.*$/g, ""));
    expect(refusedSwitch(true, used, name => names.includes(name))).toBeNull();
  });

  it("lets a CDP test build take every switch", () => {
    const { outputFiles } = buildSync({ entryPoints: ["src/main/launchSnapshot.ts"], define: { __AGENC_TEST_CDP__: "true" }, format: "cjs", platform: "node", write: false });
    const compiled = { exports: {} as { refusedSwitch: typeof refusedSwitch } };
    new Function("module", "exports", "require", outputFiles[0]!.text)(compiled, compiled.exports, () => ({}));
    expect(compiled.exports.refusedSwitch(true, ["--remote-debugging-port=0", "--js-flags=--trace"], () => true)).toBeNull();
  });

  it("knows an installed app whose program has another name", () => {
    expect(runsUnderAnotherName(false, "/home/ada/copy/resources/app.asar")).toBe(true);
    expect(runsUnderAnotherName(true, "/opt/AgenC/resources/app.asar")).toBe(false);
    expect(runsUnderAnotherName(false, "/home/ada/agenc-desktop")).toBe(false);
  });

  it("checks all of it before the profile lock, and drops the variables after an earlier version's starts are told apart", () => {
    const early = readFileSync("src/main/macEarlyLock.ts", "utf8");
    const order = ["refusedSwitch(app.isPackaged", "runsUnderAnotherName(app.isPackaged, app.getAppPath())", "earlierStart({", "of DROPPED_ENVIRONMENT) delete process.env[name]", "startMacInstance({"];
    expect(order.map(text => early.indexOf(text))).toEqual(order.map(text => early.indexOf(text)).sort((a, b) => a - b));
    expect(order.every(text => early.includes(text))).toBe(true);
  });

  it("strips debugging switches and separate values before a relaunch", () => {
    const snapshot = captureLaunchSnapshot(["app", "--profile=x", "--remote-debugging-port", "0",
      "-remote-debugging-address=localhost", "/remote-debugging-pipe", "--other"]);
    expect(snapshot.argv).toEqual(["app", "--profile=x", "--other"]);
  });

  it("falls back to the root when the launch folder is gone", () => {
    expect(captureLaunchSnapshot([], {}, () => { throw new Error("ENOENT: uv_cwd"); }).cwd).toBe("/");
    expect(LAUNCH_SNAPSHOT.argv[0]).toBe(process.argv[0]);
  });
});
