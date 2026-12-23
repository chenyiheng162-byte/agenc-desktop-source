/**
 * Servers of the person's that run what they are sent (container engines, virtual machines, terminals, editors): a walled
 * agent connects to none of them, so what it starts stays in its wall, and its own servers keep working.
 */
import { describe, expect, it } from "vitest";
import { wallNotice } from "../../shared/wallNotice.js";
import { bubblewrapCommand, LINUX_RUN_DENIED, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { linuxAccess, macAllows } from "./wallModel.js";

const T = "/private/var/folders/ab/c0d1/T";
const uid = 501;
const plan: ConfinementPlan = { harness: "claude-code", home: "/Users/p", cwd: "/Users/p/project", userDataPath: "/Users/p/Library/Application Support/AgenC",
  controlSocketDir: "/private/tmp/agenc-dc-OWN111", walletSocketDir: `${T}/agenc-desktop-wallet-${uid}`, configDir: `${T}/agenc-oa-OWN111`, tempDir: T, uid };

describe("servers that run what they are sent", () => {
  it.each(Object.keys(HARNESSES) as HarnessId[])("answer %s on macOS only when they are its own", harness => {
    const profile = seatbeltCommand({ ...plan, harness }, { file: "/bin/sh", args: [] }, `${T}/agenc-oa-OWN111/p.sb`).files[0]!.content;
    const connects = (path: string) => macAllows(profile, "network-outbound", path);
    for (const socket of [`${T}/.screen/1.ttys001.mac`, "/private/tmp/screens/S-p/1.x", "/private/tmp/uscreens/S-p/1.x", `${T}/emacs${uid}/server`, `${T}/nvim.p/aB1/nvim.1.0`,
      `${T}/zellij-${uid}/0.43.1/main`, `${T}/Alacritty-1.sock`, `${T}/kitty-1`, "/private/tmp/kitty", `${T}/podman/podman-machine-default-api.sock`,
      "/private/var/run/docker.sock", "/private/var/run/multipass_socket", "/Users/p/.orbstack/run/docker.sock", "/Users/p/.colima/default/docker.sock",
      "/Users/p/.lima/default/sock/docker.sock", "/Users/p/.rd/docker.sock", "/Users/p/.docker/run/docker.sock", "/Users/p/.pm2/rpc.sock",
      "/Users/p/.local/share/wezterm/gui-sock-1", "/Users/p/Library/Application Support/iTerm2/private/socket",
      // Docker Desktop's own beside the one in ~/.docker, Rancher Desktop's machine, VirtualBox.
      "/Users/p/Library/Containers/com.docker.docker/Data/docker.raw.sock", "/Users/p/Library/Application Support/rancher-desktop/lima/0/ssh.sock", "/private/tmp/.vbox-p-ipc/ipcd",
      // Editors, and a running browser or an app built on one.
      "/Users/p/Library/Application Support/Code/1.96-main.sock", "/Users/p/Library/Application Support/Some Editor/2.4.-main.sock", `${T}/vscode-git-1f2e3d4c5b.sock`,
      `${T}/vscode-ipc-0a1b.sock`, "/Users/p/Library/Caches/JetBrains/IntelliJIdea2026.1/.port", "/Users/p/Library/Caches/Google/AndroidStudio2026.1/.port",
      `${T}/.com.google.Chrome.aB1cD2/SingletonSocket`, `${T}/tmate-${uid}/default`,
      // Agents that hold keys and passwords open.
      `${T}/ssh-aB1cD2eF3g/agent.4321`, "/private/tmp/ssh-aB1cD2eF3g/agent.4321", `${T}/rbw-${uid}/socket`]) expect([socket, connects(socket)]).toEqual([socket, false]);
    // Its own, a development server's, a database's, and what tests make in the temporary folder.
    for (const socket of [`${T}/agenc-oa-OWN111/tmux-${uid}/default`, `${T}/agenc-oa-OWN111/pm2/rpc.sock`, "/Users/p/project/dev.sock", "/private/tmp/.s.PGSQL.5432", `${T}/vite-1.sock`,
      `${T}/podman-notes.sock`, "/private/tmp/kitty-pictures/dev.sock", "/private/var/run/mDNSResponder", `${T}/ssh-test/server.sock`, `${T}/vscode-notes/dev.sock`,
      "/Users/p/Library/Application Support/Herd/herd84.sock", "/Users/p/project/SingletonSocket"]) expect([socket, connects(socket)]).toEqual([socket, true]);
    // Claude's extension in the person's browser answers Claude Code, whose it is.
    expect(connects("/private/tmp/claude-mcp-browser-bridge-p/4321.sock")).toBe(harness === "claude-code");
  });

  it("are not in the Linux wall: Multipass beside the container engines", () => {
    expect(LINUX_RUN_DENIED).toEqual(expect.arrayContaining(["docker.sock", "podman", "multipass_socket", "screen"]));
    const { args } = bubblewrapCommand({ ...plan, home: "/home/p", cwd: "/home/p/project", userDataPath: "/home/p/.config/AgenC", tempDir: "/tmp" }, { file: "/bin/sh", args: [] },
      { scope: null, devices: () => [], exists: path => path === "/var/snap/multipass/common" ? "dir" : null,
        runEntries: () => [{ name: "multipass_socket", kind: "file" }, { name: "cups", kind: "dir" }, { name: "postgresql", kind: "dir" }] });
    expect(linuxAccess(args, "/run/multipass_socket")).toBe("none");
    expect(linuxAccess(args, "/var/snap/multipass/common/multipass_socket")).toBe("none");
    // Printing and a database of the person's stay, for the work they let an agent do.
    for (const kept of ["/run/cups/cups.sock", "/run/postgresql/.s.PGSQL.5432"]) expect(linuxAccess(args, kept)).toBe("write");
  });

  it("are named in the chat as before when a container engine does not answer", () => {
    for (const output of ["Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
      "Cannot connect to the Docker daemon at unix:///Users/p/.orbstack/run/docker.sock. Is the docker daemon running?"]) expect(wallNotice(output)?.kind).toBe("service");
  });
});
