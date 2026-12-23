/**
 * Making a backup that survives this computer. The file is sealed with a
 * recovery code that is shown once, here. Nobody types it back. The file
 * alone is useless, so it can leave through the chat. It counts only once the
 * owner has seen it somewhere else.
 */
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import {
  BACKUP_WORDS, backupFileName, backupNeed, copyOf, fileDigest, keepCopy, newBackupName, readBackupNote, servicesOf, writeBackupNote, type BackupNeed, type BackupNote,
} from "./backups.js";
import { refreshStatus } from "./bar.js";
import { newRecoveryCode, UNSEEN } from "./code.js";
import { when } from "../words.js";
import { Interrupted } from "./pages.js";
import { LostAnswer } from "./talk.js";
import { PAGE_IDLE_MS, why, withPassphrase, type App } from "./yes.js";

/** Writing the code down takes a while, and the file needs it. */
const CODE_IDLE_MS = 60 * 60_000;

/** How safe the money is, with the wallet's own view that says so. Null: it did not answer. */
export async function readNeed(app: App, answers = true): Promise<{ readonly need: BackupNeed; readonly note: BackupNote | null; readonly view: WalletOverview | null }> {
  const note = readBackupNote(app.home);
  const view = answers ? await app.talk.read("overview", { localOnly: true }).catch(() => null) : null;
  return { note, need: backupNeed(note, view), view };
}

/** The backup page: what there is, and the next step to a backup that survives. */
export async function backup(app: App): Promise<void> {
  const { ui } = app;
  for (;;) {
    ui.busy("Backup", ["Looking at your backup."]);
    const { need, note } = await readNeed(app);
    const pick = await ui.choose<"new" | "send" | "back">({
      title: "Backup",
      body: [
        { text: BACKUP_WORDS[need], tone: need === "good" ? "good" : "alarm" },
        "",
        ...(note === null ? [] : [`The newest one was made ${when(note.madeAt)}: ${backupFileName(note)}`, ""]),
        "A backup is a file and a recovery code. The code is on your paper only. With both you get your wallet back on any computer, also in the AgenC desktop app, and you choose a new passphrase there.",
      ],
      idleMs: PAGE_IDLE_MS,
      options: [
        ...(need === "unconfirmed" ? [{ key: "1", label: "Get the file onto my phone", value: "send" as const }] : []),
        { key: need === "unconfirmed" ? "2" : "1", label: note === null ? "Make a backup" : "Make a new backup", value: "new" as const },
        { key: "b", label: "Back", value: "back" as const },
      ],
    });
    if (pick === "back") return;
    const file = pick === "send" ? note! : await makeBackup(app);
    // Once it is safe there is nothing left to do here.
    if (file !== null && await carryAway(app, file)) return;
  }
}

/** Show a new code, then seal the wallet with it. Null when the person leaves before the file exists. */
export async function makeBackup(app: App): Promise<BackupNote | null> {
  const { ui, home, talk, now } = app;
  const code = newRecoveryCode();
  const groups = code.split("-");
  const ready = await ui.choose<"noted" | "back">({
    title: "Your recovery code",
    body: [
      "Write this code on paper now. It is shown only here and only once. AgenC does not keep it and cannot look it up.",
      "",
      { text: `    ${groups.slice(0, 4).join("  ")}`, tone: "strong" },
      { text: `    ${groups.slice(4).join("  ")}`, tone: "strong" },
      "",
      `Compare your note with it, group by group. Never send the code in the chat and take no picture of it on this computer. ${UNSEEN}`,
    ],
    idleMs: CODE_IDLE_MS,
    options: [
      { key: "1", label: "I have written it down", value: "noted" },
      { key: "b", label: "Stop, make no backup now", value: "back" },
    ],
    preselected: 0,
  });
  if (ready === "back") return null;

  const { name, mark } = newBackupName(now());
  const file = home.path("backups", name);
  let problem: string | null = null;
  for (;;) {
    const tried = problem;
    try {
      const made = await withPassphrase(app, {
        title: "Make the backup",
        body: [
          ...(tried === null ? [] : [{ text: tried, tone: "alarm" as const }, ""]),
          "Type your passphrase to make the backup. It costs nothing and sends nothing.",
        ],
        sending: "Sealing your wallet with the code.",
      }, async (secret) => {
        await talk.order("owner.run", { secret, method: "backup.export", params: { password: code, file } });
        ui.busy("Make the backup", ["The file is written. Opening it with your code to see that it works."]);
        // Read from the disk, with the code that was shown.
        const seen = await talk.read("backup.check", { password: code, file });
        const view = await talk.read("overview", { localOnly: true });
        if (seen.main !== app.config.owner) throw new Error("The backup holds another wallet.");
        const note: BackupNote = {
          v: 1, owner: seen.main, file, mark, madeAt: seen.createdAt, sha256: fileDigest(file), services: servicesOf(view.agents), confirmedAt: null,
        };
        writeBackupNote(home, note);
        try {
          keepCopy(file);
        } catch (error) {
          // The backup is as good without it.
          app.log(`The backup has no second copy: ${String(error)}`);
        }
        return note;
      });
      return made;
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      problem = `${error instanceof LostAnswer ? "AgenC did not answer in time." : why(app, error)} There is no new backup yet. Please try again.`;
    }
  }
}

/**
 * Bring the file to another device, and hear from the owner that it is there.
 * The page names the file exactly, so that the bot sends this one, and the
 * letters that tell it from an older one. Nobody types them. Answers whether
 * the owner has it there.
 */
async function carryAway(app: App, note: BackupNote): Promise<boolean> {
  const { ui, home, now } = app;
  const copy = copyOf(note.file);
  const folder = `${dirname(note.file).replace(homedir(), "~")}${copy === null ? "" : ` and in ${copy}`}`;
  const there = await ui.choose<"there" | "later">({
    title: "Now get the file off this computer",
    body: [
      { text: "The backup is made and it opens with your code.", tone: "good" },
      "",
      { text: "1. Write to your bot in the chat:", hang: 3 },
      { text: `   Send me my AgenC backup file ${backupFileName(note)}`, hang: 3, tone: "strong" },
      { text: `2. Save it on your phone or in your cloud. ${note.mark} is in its name. Only your code opens it.`, hang: 3 },
      "",
      `If your bot cannot send it, copy it another way. It lies in ${folder}`,
    ],
    idleMs: CODE_IDLE_MS,
    options: [{ key: "1", label: "It is on my phone now", value: "there" }, { key: "b", label: "Later, remind me", value: "later" }],
  });
  if (there === "later") return false;
  writeBackupNote(home, { ...note, confirmedAt: now() });
  await refreshStatus(app);
  await ui.read({
    title: "Your backup is safe",
    body: ["The file is on another device, and the code is on your paper. Keep them apart.", "",
      "Orders and jobs that start later are not in it. After a new service or wallet this screen reminds you to make a new one."],
    idleMs: PAGE_IDLE_MS,
  });
  return true;
}
