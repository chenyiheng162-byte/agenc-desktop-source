/**
 * Desktop's own temporary folders. On Linux a walled agent has a temporary folder of its own; on macOS it shares the
 * person's, and of Desktop's folders there it reaches the ones made for its own launch and no other.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bubblewrapCommand, DESKTOP_TEMP_NAMES, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { writePrivate } from "./launcher.js";
import { linuxAccess, macAccess, macAllows } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const T = "/private/var/folders/ab/c0d1/T";
const uid = 501;
const own = `${T}/agenc-oa-OWN111`;
const socket = "/private/tmp/agenc-dc-OWN111";
const plan: ConfinementPlan = { harness: "claude-code", home: "/Users/p", cwd: "/Users/p/project", userDataPath: "/Users/p/Library/Application Support/AgenC",
  controlSocketDir: socket, walletSocketDir: `${T}/agenc-desktop-wallet-${uid}`, configDir: own, tempDir: T, uid };
const profileOf = (of: ConfinementPlan) => seatbeltCommand(of, { file: "/bin/sh", args: [] }, join(of.configDir, "agenc-outside-agent.sb")).files[0]!.content;

describe("Desktop's temporary folders", () => {
  it.each((Object.keys(HARNESSES) as HarnessId[]).flatMap(harness => (["everywhere", "project"] as const).map(writes => [harness, writes] as const)))(
    "are closed to %s on macOS but for its own launch's (writes %s)", (harness, writes) => {
      const profile = profileOf({ ...plan, harness, writes });
      for (const folder of [T, "/private/tmp"]) {
        for (const name of DESKTOP_TEMP_NAMES) {
          const other = `${folder}/${name}OTHER1/file`;
          expect([other, macAccess(profile, other), macAllows(profile, "network-outbound", other)]).toEqual([other, "none", false]);
        }
      }
      // Core's session files, beside the folder of its daemon that was closed already.
      expect(macAccess(profile, `${T}/agenc-${uid}/session/x`)).toBe("none");
      // Its own: the settings and sockets it keeps there (tmux, screen), and Desktop's control socket. Not the wall's text.
      expect(macAccess(profile, `${own}/agenc-market-mcp.json`)).toBe("write");
      expect(macAllows(profile, "network-outbound", `${own}/tmux-${uid}/default`)).toBe(true);
      expect(macAllows(profile, "network-outbound", `${socket}/control.sock`)).toBe(true);
      // Desktop's control socket is connected to, and its folder is Desktop's alone to change.
      expect(macAccess(profile, `${socket}/control.sock`)).toBe("read");
      for (const [operation, path] of [["file-write-create", `${socket}/new`], ["file-write-unlink", `${socket}/control.sock`], ["file-write-unlink", socket]] as const) {
        expect([operation, path, macAllows(profile, operation, path)]).toEqual([operation, path, false]);
      }
      expect(macAccess(profile, `${own}/agenc-outside-agent.sb`)).toBe("read");
      expect(macAllows(profile, "file-write-unlink", own)).toBe(false);
      // The rest of the temporary folder is the agent's as before, a copy of AgenC's own source among it.
      for (const file of [`${T}/x`, `${T}/agenc-core/README.md`, "/private/tmp/agenc-desktop/src/a.ts", "/private/tmp/build/x"]) {
        expect([file, macAccess(profile, file)]).toEqual([file, "write"]);
      }
    });

  it("give a check that runs in one its empty folder, and a folder of another kind nothing", () => {
    // The sign-in and usage checks (signInState.ts, cliPlanWindows.ts) work in the folder that holds their wall.
    const check = `${T}/agenc-signin-OWN111`;
    const profile = profileOf({ ...plan, harness: "codex", cwd: check, configDir: check, controlSocketDir: check });
    expect(macAccess(profile, `${check}/x`)).toBe("write");
    expect(macAccess(profile, `${T}/agenc-signin-OTHER1/x`)).toBe("none");
    // A private folder outside the temporary one (botClient.ts) needs no rule and gets none.
    const bot = profileOf({ ...plan, harness: "codex", configDir: "/Users/p/.agenc-bot-OWN111", cwd: "/Users/p/.agenc-bot-OWN111" });
    expect(bot).not.toContain('(allow file-read* file-write* (subpath "/Users/p/.agenc-bot-OWN111"))');
  });

  it("are not in the Linux wall at all, whose temporary folder is its own", () => {
    for (const tempDir of ["/tmp", "/home/p/tmp"]) {
      const { args } = bubblewrapCommand({ ...plan, home: "/home/p", cwd: "/home/p/project", userDataPath: "/home/p/.config/AgenC", walletSocketDir: `${tempDir}/w`,
        tempDir, configDir: `${tempDir}/agenc-oa-OWN111`, controlSocketDir: "/tmp/agenc-dc-OWN111" }, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] });
      for (const name of DESKTOP_TEMP_NAMES) expect(linuxAccess(args, `${tempDir}/${name}OTHER1/file`)).toBe("none");
      expect(linuxAccess(args, `${tempDir}/agenc-oa-OWN111/c.json`)).toBe("write");
      expect(linuxAccess(args, "/tmp/agenc-dc-OWN111/control.sock")).toBe("read");
    }
    // A check keeps its one folder to write to.
    const check = "/tmp/agenc-signin-OWN111";
    const { args } = bubblewrapCommand({ ...plan, harness: "codex", home: "/home/p", cwd: check, configDir: check, controlSocketDir: check, tempDir: "/tmp" },
      { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] });
    expect(linuxAccess(args, `${check}/x`)).toBe("write");
  });

  it("keep a control socket outside the temporary folder unchanged too", () => {
    const profile = profileOf({ ...plan, controlSocketDir: "/Users/p/elsewhere/dc" });
    expect([macAccess(profile, "/Users/p/elsewhere/dc/control.sock"), macAllows(profile, "network-outbound", "/Users/p/elsewhere/dc/control.sock")]).toEqual(["read", true]);
    expect(macAccess(profile, "/Users/p/elsewhere/other")).toBe("write");
  });

  it("are all in the list: every temporary folder the main process makes starts with one of its names", () => {
    const main = join(import.meta.dirname, "..");
    // The no-window client's and the bot's own programs start no agent beside them; "ac-" is the former's socket test.
    const files = (readdirSync(main, { recursive: true }) as string[]).map(file => file.replaceAll("\\", "/"))
      .filter(file => file.endsWith(".ts") && !file.includes(".test.") && !/^(?:headless|web)\/|testSupport\//.test(file));
    const names = files.flatMap(file => [...readFileSync(join(main, file), "utf8")
      .matchAll(/mkdtemp(?:Sync)?\((?:path\.)?join\((?:os\.)?(?:tmpdir\(\)|await realpath\("\/tmp"\)|this\.#tempRoot\(\)|(?:this\.)?deps\.tmpRoot), "([^"]+)"/g)].map(found => [file, found[1]!] as const));
    expect(names.length).toBeGreaterThan(12);
    names.push(["market/marketRooms.ts", /JOB_PROJECT_PREFIX = "\/tmp\/([^"]+)"/.exec(readFileSync(join(main, "market", "marketRooms.ts"), "utf8"))![1]!]);
    names.push(["native/wallet-process.c", /"%s\/(agenc-pin-)XXXXXX"/.exec(readFileSync(join(main, "..", "..", "native", "wallet-process.c"), "utf8"))![1]!]);
    for (const [file, name] of names) expect([file, name, DESKTOP_TEMP_NAMES.some(known => name.startsWith(known))]).toEqual([file, name, true]);
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("Desktop's control socket in this computer's own wall", () => {
  it.each(["claude-code", "codex"] as const)("takes %s's connection, and its folder no change", async harness => {
    const control = realpathSync(mkdtempSync("/tmp/agenc-dc-"));
    const mine = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "agenc-oa-")));
    const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
    mkdirSync(parent, { recursive: true });
    const home = realpathSync(mkdtempSync(join(parent, "wall-temp-")));
    cleanup.push(control, mine, home);
    mkdirSync(join(home, "project"));
    const server = createServer(client => client.end()).listen(join(control, "control.sock"));
    await new Promise(resolve => server.once("listening", resolve));
    try {
      const of: ConfinementPlan = { harness, home, cwd: join(home, "project"), userDataPath: join(home, "ud"), controlSocketDir: control, walletSocketDir: join(home, "w"),
        configDir: mine, uid: process.getuid!() };
      const program = { file: process.execPath, args: ["-e", `const fs = require("fs"), dir = ${JSON.stringify(control)};
        const refused = name => { try { ({ make: () => fs.writeFileSync(dir + "/new", ""), remove: () => fs.unlinkSync(dir + "/control.sock"), move: () => fs.renameSync(dir + "/control.sock", dir + "/x") })[name](); return name + " done"; } catch { return name + " refused"; } };
        console.log(["make", "remove", "move"].map(refused).join(", "));
        require("net").connect(dir + "/control.sock").on("connect", () => { console.log("connected"); process.exit(0); }).on("error", error => { console.log(error.code); process.exit(1); });`] };
      const profile = join(mine, "agenc-outside-agent.sb");
      const command = canSeatbelt ? seatbeltCommand(of, program, profile) : bubblewrapCommand(of, program);
      for (const file of command.files) writePrivate(profile, file.content);
      const run = spawnSync(command.file, [...command.args], { cwd: of.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: home } });
      expect(run.stdout).toBe("make refused, remove refused, move refused\nconnected\n");
      expect(readdirSync(control)).toEqual(["control.sock"]);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

describe.skipIf(!canSeatbelt)("the same in the real macOS wall", () => {
  it.each(["claude-code", "codex"] as const)("lets %s use its own launch's folder and reach no other's", harness => {
    const temp = realpathSync(tmpdir());
    const [mine, other] = ["agenc-oa-", "agenc-oa-"].map(name => { const dir = mkdtempSync(join(temp, name)); cleanup.push(dir); return dir; }) as [string, string];
    const home = join(mine, "home");
    mkdirSync(join(home, "project"), { recursive: true });
    writeFileSync(join(other, "agenc-market-mcp.json"), "{}");
    const of: ConfinementPlan = { harness, home, cwd: join(home, "project"), userDataPath: join(home, "ud"), walletSocketDir: join(home, "w"), configDir: mine, uid: process.getuid!() };
    const profile = join(mine, "agenc-outside-agent.sb");
    const script = [`echo mine > '${mine}/made' && cat '${mine}/made'`, `cat '${other}/agenc-market-mcp.json'`, `echo x > '${other}/agenc-market-mcp.json'`,
      `echo x > '${profile}'`, `mv '${mine}' '${mine}-moved'`, "true"].join("; ");
    const command = seatbeltCommand(of, { file: "/bin/sh", args: ["-c", script] }, profile);
    writePrivate(profile, command.files[0]!.content);
    const run = spawnSync(command.file, [...command.args], { cwd: of.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: home } });
    expect(run.stdout).toBe("mine\n");
    expect(readFileSync(join(other, "agenc-market-mcp.json"), "utf8")).toBe("{}");
    expect(readFileSync(profile, "utf8")).toBe(command.files[0]!.content);
  });
});
