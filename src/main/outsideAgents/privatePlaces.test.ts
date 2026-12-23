/**
 * What the person keeps to themselves, seen from inside an outside agent's wall: the data of browsers, mail and messengers,
 * password managers and wallets, histories and password files is out of reach on macOS and Linux, however an app was
 * installed, and what agents and developer tools work from stays in reach.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bubblewrapCommand, deniedPaths, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { writePrivate } from "./launcher.js";
import { privateChatsRoot } from "./privateChats.js";
import { PRIVATE_PLACES } from "./privatePlaces.js";
import { linuxAccess, macAccess, macAllows, type Access } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const AGENTS = Object.keys(HARNESSES) as HarnessId[];

/** One file of each kind of app, where the app keeps it on macOS. */
const ON_MACOS = [
  "Library/Application Support/Google/Chrome/Default/Cookies", "Library/Application Support/Google/Chrome/Default/Login Data",
  "Library/Application Support/Google/Chrome Beta/Default/Cookies", "Library/Application Support/Google/Chrome/Local State",
  "Library/Application Support/Firefox/Profiles/x.default/cookies.sqlite", "Library/Application Support/Firefox/Profiles/x.default/logins.json",
  "Library/Application Support/BraveSoftware/Brave-Browser/Default/Cookies", "Library/Application Support/Microsoft Edge/Default/Cookies",
  "Library/Application Support/Arc/User Data/Default/Cookies", "Library/Application Support/Vivaldi/Default/Cookies",
  "Library/Application Support/com.operasoftware.Opera/Default/Cookies", "Library/Caches/Google/Chrome/Default/Cache/Cache_Data/0",
  "Library/Safari/History.db", "Library/Cookies/Cookies.binarycookies", "Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies",
  "Library/Containers/com.apple.Safari.WebApp/Data/x", "Library/HTTPStorages/com.example.app.binarycookies", "Library/WebKit/com.example.app/WebsiteData/x",
  "Library/Mail/V10/x.emlx", "Library/Messages/chat.db", "Library/Application Support/AddressBook/AddressBook-v22.abcddb",
  "Library/Calendars/Calendar.sqlitedb", "Library/Accounts/Accounts4.sqlite", "Library/Application Support/MobileSync/Backup/x/Manifest.db",
  "Library/Group Containers/group.com.apple.notes/NoteStore.sqlite", "Library/Containers/com.apple.mail/Data/x",
  "Library/Application Support/Slack/storage/root-state.json", "Library/Application Support/discord/Local Storage/leveldb/000003.log",
  "Library/Application Support/Signal/config.json", "Library/Group Containers/6N38VWS5BX.ru.keepcoder.Telegram/stable/x", "Library/Thunderbird/Profiles/x/logins.json",
  "Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock", "Library/Application Support/Bitwarden CLI/data.json",
  "Library/Application Support/Exodus/exodus.wallet/seed.seco", "Library/Application Support/Bitcoin/wallets/x/wallet.dat", ".electrum/wallets/default_wallet",
  "Library/Application Support/Ledger Live/app.json",
  // An app no list names, built on a browser; and an editor's token store.
  "Library/Application Support/Some New App/Cookies", "Library/Application Support/Some New App/Cookies-journal", "Library/Application Support/Vendor/App/Network/Cookies",
  "Library/Application Support/Some New App/Partitions/main/Local Storage/leveldb/CURRENT", "Library/Application Support/Some New App/IndexedDB/x/1.log",
  "Library/Application Support/Code/User/globalStorage/state.vscdb", "Library/Application Support/Cursor/User/globalStorage/state.vscdb",
  // The IDEs' own password files, by product and version; Docker Desktop's settings, which say what its machine is given.
  "Library/Application Support/JetBrains/IntelliJIdea2026.1/c.kdbx", "Library/Application Support/JetBrains/IntelliJIdea2026.1/c.pwd",
  "Library/Application Support/Google/AndroidStudio2026.1/c.kdbx", "Library/Group Containers/group.com.docker/settings-store.json",
];

/** The same on Linux: a package of the distribution's, a snap (Ubuntu's own Firefox and Chromium) and a Flatpak. */
const ON_LINUX = [
  ".mozilla/firefox/x.default/cookies.sqlite", ".config/mozilla/firefox/x.default/cookies.sqlite", "snap/firefox/common/.mozilla/firefox/x.default/cookies.sqlite",
  ".var/app/org.mozilla.firefox/.mozilla/firefox/x.default/logins.json", ".cache/mozilla/firefox/x.default/cache2/entries/0",
  ".config/google-chrome/Default/Cookies", ".config/google-chrome-beta/Default/Cookies", ".config/chromium/Default/Login Data",
  "snap/chromium/common/chromium/Default/Cookies", ".var/app/com.google.Chrome/config/google-chrome/Default/Cookies", ".config/BraveSoftware/Brave-Browser/Default/Cookies",
  ".config/microsoft-edge/Default/Cookies", ".config/vivaldi/Default/Cookies", ".config/opera/Default/Cookies", ".librewolf/x.default/cookies.sqlite",
  ".thunderbird/x.default/logins.json", "snap/thunderbird/common/.thunderbird/x.default/logins.json", ".local/share/evolution/mail/local/x",
  ".config/Slack/Cookies", "snap/slack/current/.config/Slack/Cookies", ".config/discord/Local Storage/leveldb/000003.log", ".config/Signal/config.json",
  ".local/share/TelegramDesktop/tdata/key_datas", ".var/app/org.signal.Signal/config/Signal/config.json",
  ".config/1Password/1password.sqlite", ".config/op/config", ".config/Bitwarden CLI/data.json", ".var/app/com.bitwarden.desktop/config/Bitwarden/data.json",
  ".local/share/kwalletd/kdewallet.kwl", ".config/Exodus/exodus.wallet/seed.seco", ".electrum/wallets/default_wallet", ".bitcoin/wallets/x/wallet.dat",
  ".ethereum/keystore/UTC--x", ".config/@trezor/suite-desktop/x", ".sui/sui_config/sui.keystore", ".config/Code/User/globalStorage/state.vscdb",
  // The IDEs' own password files, by product and version, and the sockets of running editors.
  ".config/JetBrains/IntelliJIdea2026.1/c.kdbx", ".config/JetBrains/IntelliJIdea2026.1/c.pwd", ".config/Google/AndroidStudio2026.1/c.kdbx",
  ".cache/JetBrains/IntelliJIdea2026.1/.port", ".local/share/zed/zed-stable.sock", ".config/Code/1.96-main.sock",
];

/** On both: what was typed, files kept for a password, remote access, and AgenC's programs without a window. */
const ON_BOTH = [
  ".bash_history", ".zsh_history", ".zsh_sessions/x.history", ".local/share/fish/fish_history", ".local/share/atuin/history.db", ".python_history", ".node_repl_history",
  ".psql_history", ".mysql_history", ".sqlite_history", ".pgpass", ".mylogin.cnf", ".authinfo", ".msmtprc", ".config/git/credentials", ".vault-token",
  ".config/sops/age/keys.txt", ".config/filezilla/sitemanager.xml", ".gitkraken/profiles/x/profile", ".putty/sessions/x", ".lpass/blob", ".config/rbw/config.json",
  ".vnc/passwd", ".config/rustdesk/RustDesk.toml", ".anydesk/service.conf", "Maildir/new/1", ".weechat/sec.conf", ".irssi/config", ".config/aerc/accounts.conf",
  ".agenc-market/secret/machine.key", ".agenc-market/wallet/vault.json", ".agenc-market/run/wallet.sock", ".agenc-market/backups/x",
  ".local/share/agenc-wallet/vault.json", ".config/agenc-worker/hot-wallet.json", ".local/state/agenc-worker/x/journal.json",
  // Sign-ins of cloud services, code hosts and package registries.
  ".fly/config.yml", ".config/.wrangler/config/default.toml", ".cloudflared/cert.pem", ".supabase/access-token", ".config/stripe/config.toml", ".railway/config.json",
  ".config/doctl/config.yaml", ".oci/config", ".s3cfg", ".config/rclone/rclone.conf", ".terraform.d/credentials.tfrc.json", ".pulumi/credentials.json", ".databrickscfg",
  ".config/glab-cli/config.yml", ".config/github-copilot/apps.json", ".cargo/credentials.toml", ".gem/credentials", ".composer/auth.json", ".kaggle/kaggle.json",
  ".appstoreconnect/private_keys/AuthKey_X.p8",
  // Servers that run what they are sent, with their keys.
  ".orbstack/run/docker.sock", ".colima/default/docker.sock", ".lima/default/sock/docker.sock", ".rd/docker.sock", ".minikube/profiles/minikube/client.key",
  ".pm2/rpc.sock", ".local/share/wezterm/gui-sock-1",
];

/** What agents and developer tools work from, and other apps' settings: in reach as before. */
const STAYS = [
  "Library/Developer/Xcode/DerivedData/x", "Library/Developer/CoreSimulator/Devices/x", "Library/Caches/pip/x", "Library/Caches/Homebrew/x",
  "Library/Caches/ms-playwright/chromium-1/x", "Library/Caches/go-build/x", "Library/Caches/CocoaPods/x", "Library/Fonts/x.ttf", "Library/Preferences/com.apple.dt.Xcode.plist",
  "Library/Android/sdk/platform-tools/adb", "Library/pnpm/store/v3/x", "Library/Python/3.14/lib/x", "Library/Application Support/pip/pip.conf",
  "Library/Application Support/go/env", "Library/Application Support/virtualenv/x", "Library/Application Support/Code/User/settings.json",
  "Library/Application Support/Google/AndroidStudio2026.1/options/x", "Library/Application Support/Some New App/settings.json",
  "Library/Containers/com.example.my-own-app/Data/Library/x.sqlite", "Library/Group Containers/ABCDE12345.com.example.shared/x",
  "Library/HTTPStorages/my-own-tool/httpstorages.sqlite", "Library/Mobile Documents/com~apple~CloudDocs/project/x",
  ".config/nvim/init.lua", ".config/git/ignore", ".config/Code/User/settings.json", ".cache/ms-playwright/chromium-1/x", ".cache/puppeteer/x", ".cache/pip/x",
  ".local/share/solana/install/x", ".foundry/bin/forge", ".cargo/bin/cargo", ".rustup/toolchains/x", ".nvm/versions/x", ".gradle/caches/x", ".m2/repository/x",
  "snap/flutter/common/flutter/bin/flutter", ".var/app/com.visualstudio.code/config/x", "Documents/report.txt",
  // A build stops without its settings, though a password can be in them.
  ".inputrc", ".gradle/gradle.properties", ".m2/settings.xml", ".config/pip/pip.conf", ".yarnrc.yml", ".nuget/NuGet/NuGet.Config", ".my.cnf", ".condarc",
  // The rest of those tools' folders, and sign-ins without which a tool does no work at all.
  ".fly/bin/flyctl", ".terraform.d/plugins/x", ".pulumi/bin/pulumi", ".cargo/registry/x", ".cargo/config.toml", ".gem/ruby/x", ".composer/composer.json", ".m2/repository/y",
  ".config/configstore/firebase-tools.json", ".config/pypoetry/auth.toml", ".cache/huggingface/token", "Library/Application Support/com.vercel.cli/auth.json",
  "Library/Preferences/netlify/config.json",
  // The rest of the IDEs', the editors' and a mail program's folders.
  "Library/Application Support/JetBrains/IntelliJIdea2026.1/options/editor.xml", "Library/Caches/JetBrains/IntelliJIdea2026.1/log/idea.log",
  ".config/JetBrains/IntelliJIdea2026.1/options/editor.xml", ".cache/JetBrains/IntelliJIdea2026.1/log/idea.log", ".local/share/zed/logs/Zed.log", ".config/zed/settings.json",
  ".config/aerc/aerc.conf",
  // AgenC's own chats without a project.
  "agenc/notes.txt",
];

/** In reach to read only (wallStarts.test.ts): shells and git read these when an agent runs a command. */
const READ = [".bashrc", ".zshrc", ".zshenv", ".profile", ".config/fish/config.fish", ".config/nushell/config.nu", ".config/zsh/.zshrc", ".gitconfig", ".config/git/config",
  // The no-window Market's program, not its data.
  ".local/share/agenc-market/current/README.md"];

function home(files: readonly string[]) {
  const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
  mkdirSync(parent, { recursive: true });
  const at = realpathSync(mkdtempSync(join(parent, "private-places-")));
  cleanup.push(at);
  const userData = join(at, "Library", "Application Support", "AgenC");
  for (const file of files) {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), "FIXTURE\n");
  }
  for (const folder of ["project", "config"]) mkdirSync(join(at, folder), { recursive: true });
  return { at, userData, project: join(at, "project") };
}

function plan(h: ReturnType<typeof home>, extra: Partial<ConfinementPlan> = {}): ConfinementPlan {
  return { harness: "claude-code", home: h.at, cwd: h.project, userDataPath: h.userData, walletSocketDir: join(h.at, "wallet"),
    configDir: join(h.at, "config"), uid: process.getuid?.() ?? 0, ...extra };
}
const macProfile = (of: ConfinementPlan) => seatbeltCommand(of, { file: "/bin/sh", args: [] }, "/private/tmp/p.sb").files[0]!.content;
const linuxArgs = (of: ConfinementPlan) =>
  bubblewrapCommand(of, { file: "/bin/sh", args: [] }, { scope: null, devices: () => [], runEntries: () => [] }).args;

describe("what the person keeps to themselves", () => {
  it.each(AGENTS)("is out of %s's reach, on macOS and Linux", harness => {
    const h = home([...ON_MACOS, ...ON_LINUX, ...ON_BOTH]);
    for (const writes of ["everywhere", "project"] as const) {
      const profile = macProfile(plan(h, { harness, writes }));
      for (const file of [...ON_MACOS, ...ON_BOTH]) {
        expect([file, macAccess(profile, join(h.at, file))]).toEqual([file, "none"]);
        expect([file, macAllows(profile, "file-read-metadata", join(h.at, file))]).toEqual([file, false]);
        expect([file, macAllows(profile, "network-outbound", join(h.at, file))]).toEqual([file, false]);
      }
      const args = linuxArgs(plan(h, { harness, writes }));
      for (const file of [...ON_LINUX, ...ON_BOTH]) expect([file, linuxAccess(args, join(h.at, file))]).toEqual([file, "none"]);
    }
  });

  it("costs a file in the project little on macOS: a few rules for all of it, none for Linux's packages", () => {
    const h = home([]);
    const profile = macProfile(plan(h));
    // The sandbox compares every file operation with one rule after the other. Before this list there were about fifty.
    const rules = profile.split("\n").filter(line => /^\((?:deny|allow) file-read\*/.test(line));
    expect(rules.length).toBeLessThan(80);
    expect(rules.filter(line => line.includes("(require-any "))).toHaveLength(5);
    for (const folder of ["snap", ".snap", ".var"]) expect(profile).not.toContain(join(h.at, folder));
    // sandbox-exec takes a limited length of paths in one rule (65535 bytes).
    expect(Math.max(...profile.split("\n").map(line => line.length))).toBeLessThan(32_000);
  });

  it("leaves what agents and developer tools work from, and other apps' settings, as they were", () => {
    const h = home([...STAYS, ...READ]);
    for (const [writes, access] of [["everywhere", "write"], ["project", "read"]] as Array<["everywhere" | "project", Access]>) {
      const profile = macProfile(plan(h, { writes }));
      const args = linuxArgs(plan(h, { writes }));
      for (const file of STAYS) {
        expect([file, macAccess(profile, join(h.at, file))]).toEqual([file, access]);
        expect([file, linuxAccess(args, join(h.at, file))]).toEqual([file, access]);
      }
      for (const file of READ) expect([file, macAccess(profile, join(h.at, file)), linuxAccess(args, join(h.at, file))]).toEqual([file, "read", "read"]);
    }
  });

  it("leaves every agent its own sign-in and folders, the login Keychain only where that is kept there", () => {
    // From harnesses.ts: each agent's own folders, and what a project-only wall lets Claude Code write besides.
    const h = home([]);
    for (const harness of AGENTS) {
      const spec = HARNESSES[harness];
      const profile = macProfile(plan(h, { harness }));
      const args = linuxArgs(plan(h, { harness }));
      for (const own of [...spec.ownHome, ...(spec.projectWallWrites?.folders ?? [])]) {
        expect([harness, own, macAccess(profile, join(h.at, own, "x"))]).toEqual([harness, own, "write"]);
        expect([harness, own, linuxAccess(args, join(h.at, own, "x")) !== "none"]).toEqual([harness, own, true]);
      }
      const keychain = macAccess(profile, join(h.at, "Library", "Keychains", "login.keychain-db"));
      expect([harness, keychain]).toEqual([harness, ["claude-code", "codex", "antigravity"].includes(harness) ? "write" : "none"]);
    }
    // No place an app keeps its data in is, holds or lies in a folder an agent works from.
    const works = AGENTS.flatMap(id => [...HARNESSES[id].ownHome, ...(HARNESSES[id].projectWallWrites?.folders ?? [])]);
    for (const place of PRIVATE_PLACES) {
      for (const own of works) expect([place, own, `${place}/`.startsWith(`${own}/`) || `${own}/`.startsWith(`${place}/`)]).toEqual([place, own, false]);
    }
  });

  it("keeps a chat's own folder whole, whatever its files are called", () => {
    const h = home([]);
    const own = join(privateChatsRoot(h.userData), "oa-one");
    mkdirSync(own, { recursive: true });
    for (const writes of ["everywhere", "project"] as const) {
      const profile = macProfile(plan(h, { cwd: own, writes }));
      for (const file of ["src/IndexedDB/open.ts", "Cookies", "User/globalStorage/a.ts"]) expect(macAccess(profile, join(own, file))).toBe("write");
    }
  });

  it("names each place as the kernel sees it when the home folder is a link", () => {
    const h = home(["Library/Safari/History.db", "Library/Application Support/Some New App/Cookies", "snap/firefox/common/x"]);
    const link = `${h.at}-link`;
    symlinkSync(h.at, link);
    cleanup.push(link);
    const linked = plan(h, { home: link });
    expect(deniedPaths(linked)).toEqual(expect.arrayContaining([join(h.at, "Library", "Safari"), join(h.at, "snap", "firefox")]));
    for (const file of ["Library/Safari/History.db", "Library/Application Support/Some New App/Cookies"]) {
      expect(macAccess(macProfile(linked), join(h.at, file))).toBe("none");
    }
    expect(linuxAccess(linuxArgs(linked), join(h.at, "snap/firefox/common/x"))).toBe("none");
  });
});

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canBwrap && !canSeatbelt)("the same in this computer's own wall", () => {
  it.each(["claude-code", "codex"] as const)("lets %s read none of the apps' files and all of the others", harness => {
    const closed = [...canSeatbelt ? ON_MACOS : ON_LINUX, ...ON_BOTH];
    const open = [...STAYS, ...READ];
    const h = home([...closed, ...open]);
    const of = plan(h, { harness });
    const script = 'while IFS= read -r file; do if cat "$HOME/$file" >/dev/null 2>&1; then echo "read $file"; else echo "closed $file"; fi; done';
    const profile = join(h.at, "config", "agenc-outside-agent.sb");
    const program = { file: "/bin/sh", args: ["-c", script] };
    const command = canSeatbelt ? seatbeltCommand(of, program, profile) : bubblewrapCommand(of, program);
    for (const file of command.files) writePrivate(profile, file.content);
    const run = spawnSync(command.file, [...command.args], { cwd: h.project, encoding: "utf8", timeout: 60_000, input: `${[...closed, ...open].join("\n")}\n`,
      env: { PATH: "/usr/bin:/bin", HOME: h.at } });
    expect(run.stdout.trim().split("\n")).toEqual([...closed.map(file => `closed ${file}`), ...open.map(file => `read ${file}`)]);
  });
});
