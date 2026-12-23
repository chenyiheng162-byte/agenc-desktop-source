/** Install, update and remove AgenC for Grok Bot. Every function returns the lines the person or the bot reads. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions } from "../../../updateManifest.js";
import { PACKAGE_FOLDER, verifyPackage } from "./packageTree.js";
import type { Places } from "./places.js";
import { assertSpace, downloadArchive, readRelease, unpack, type Feed } from "./release.js";
import { CANNOT_TELL, changeVersion, finishChange, readStep, stopForRemoval, type Background, type Outcome } from "./switchVersion.js";
import {
  assertCommandFree, commandLinked, damage, dropLeftovers, inUse, linkCommand, lockPrograms, ownedVersion, placeVersion, removePrograms, useVersions,
} from "./versions.js";

export interface Setup {
  readonly places: Places;
  /** Null in a private version. It has no release page: whoever gave the file away also gave its checksum. */
  readonly feed: Feed | null;
  /** The Node.js that runs this program. */
  readonly node: string;
  readonly background: Background;
  /** Start every part of an unpacked package once, without network, wallet or home folder. Throws when one does not start. Answers the tools it offers a chat. */
  tryParts(folder: string): Promise<readonly string[]>;
  /** Whether a wallet was made on this computer. Its folder is `places.state`. */
  hasWallet(): boolean;
  /** Whether AgenC keeps the passphrase of that wallet itself, because the person decides in the chat. */
  keepsPassphrase(): boolean;
  /** Says what is going on while an update runs. */
  tell(line: string): void;
}

export interface Said {
  readonly ok: boolean;
  readonly lines: readonly string[];
}
const said = (...lines: string[]): Said => ({ ok: true, lines });
const refused = (...lines: string[]): Said => ({ ok: false, lines });

const KEPT = "Your wallet and its records were not touched.";
/** The tool that brings the person's yes. A version without it knows only the AgenC screen. */
const ANSWERS = "market_answer";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * What is left to do in the chat, for the bot that ran the installer. The person asked for AgenC, and without this connector
 * there is none in the chat, so the bot adds it now. The command stays the same in every version.
 */
export function connectorLines({ places: { command }, hasWallet }: Pick<Setup, "places" | "hasWallet">): string[] {
  return [
    "To finish the install, add this connector now, if it is not there yet:",
    "",
    "  Name       AgenC Market",
    "  Type       Command",
    `  Command    ${command}`,
    "  Arguments  leave empty",
    "",
    "If you cannot add it, the person does: Connect apps, Add a custom connector.",
    `If something does not work, run: ${command} --check`,
    "",
    "Then tell the person that AgenC is ready and end your turn. Its tools are",
    "there from their next message, such as \"Show me two open jobs\" or \"What is",
    `your wallet address?"${hasWallet() ? "" : " The wallet is made then, by itself."}`,
  ];
}

const sayOutcome = (outcome: Outcome, places: Places): Said => {
  if (outcome.kind === "open") {
    return refused(outcome.open, outcome.open === CANNOT_TELL ? "Nothing was changed. Try again in a minute. If it stays so, run the AgenC installer again."
      : "Nothing was changed. Run this again when it is done.");
  }
  if (outcome.kind === "changed") {
    const { from, to, runs } = outcome;
    const back = from !== null && compareVersions(to, from) < 0;
    return said(`AgenC ${to} is ${back ? "in use again" : "installed"}${runs ? " and running" : ""}.`, KEPT, ...(from === null ? [] :
      [`AgenC ${from} is kept. To ${back ? "use it again" : "go back"}, run: ${places.command} update${back ? "" : " --back"}`]));
  }
  return refused(`AgenC ${outcome.to} did not start: ${outcome.why}`, `AgenC ${outcome.current} is in use again.`, KEPT,
    ...(outcome.ran && !outcome.runs ? [`It is not running yet. Run ${places.command} --check to see why.`] : []));
};

async function locked(setup: Setup, change: () => Promise<Said>, work?: string): Promise<Said> {
  const release = lockPrograms(setup.places);
  try {
    // A change the computer cut off comes first: this one starts from a version that works.
    await finishChange(setup.places, setup.background);
    dropLeftovers(setup.places, Date.now(), work);
    return await change();
  } finally { release(); }
}

/** Whether the installer has anything to do. It asks this before it downloads. */
export function alreadyInstalled(setup: Setup, version: string, digest: string): Said | null {
  const { places } = setup;
  const { current } = inUse(places);
  if (current === null || readStep(places) !== null || !commandLinked(places) || damage(places, current) !== null) return null;
  const order = compareVersions(current, version);
  if (order < 0 || (order === 0 && ownedVersion(places, current) !== digest)) return null;
  return said(order === 0 ? `AgenC ${current} is already installed. Nothing was changed.` :
    `AgenC ${current} is installed. It is newer than this installer. Nothing was changed.`, "", ...connectorLines(setup));
}

/** The installer unpacked `work` after it compared the archive with its own pin. In a release the release key has to agree. */
export function install(setup: Setup, work: string, digest: string): Promise<Said> {
  const { places, feed, node } = setup;
  return locked(setup, async () => {
    const staged = join(work, PACKAGE_FOLDER);
    const version = verifyPackage(staged);
    const done = alreadyInstalled(setup, version, digest);
    if (done !== null) return done;
    // An older version never takes the place of a newer one, whatever that one misses.
    const newer = inUse(places).current;
    if (newer !== null && compareVersions(newer, version) > 0) {
      const broken = damage(places, newer);
      if (broken !== null) return refused(broken, `AgenC ${newer} is installed, and this installer is older. Nothing was changed. Run the installer of AgenC ${newer} or a newer one.`, KEPT);
      linkCommand(places, node);
      return said(`AgenC ${newer} is installed. It is newer than this installer. Only its command was put in place again.`, "", ...connectorLines(setup));
    }
    assertCommandFree(places);
    const archive = readFileSync(join(work, "archive"));
    if (sha256(archive) !== digest) throw new Error("The file does not have the checksum it should have. Nothing was changed.");
    if (feed !== null) {
      const { file } = await readRelease(feed, version);
      if (archive.length !== file.size || createHash("sha512").update(archive).digest("base64") !== file.sha512) {
        throw new Error("The download is not the signed file. Nothing was changed.");
      }
    }
    await setup.tryParts(staged).catch((error: Error) => {
      throw new Error(`Version ${version} does not start on this computer: ${error.message.replace(/\.?$/, ".")} Nothing was changed.`);
    });
    const { current, previous } = inUse(places);
    if (current === null || current === version) {
      placeVersion(places, staged, digest);
      useVersions(places, { current: version, previous });
      linkCommand(places, node);
      return said(...(current === null ? [`AgenC ${version} is installed in ${places.programs}.`] : [`AgenC ${version} is repaired. ${KEPT}`]),
        ...(current === null && setup.hasWallet() ? ["Your wallet from before is still here, with its limits and records."] : []),
        "", ...connectorLines(setup));
    }
    placeVersion(places, staged, digest);
    const outcome = await changeVersion(places, setup.background, version);
    if (outcome.kind !== "changed") return sayOutcome(outcome, places);
    linkCommand(places, node);
    return said(...sayOutcome(outcome, places).lines, "", ...connectorLines(setup));
  }, work);
}

/** From a file the person attached to the chat, with the checksum they were given. Then the same as after a download. */
export async function installFile(setup: Setup, file: string, digest: string): Promise<Said> {
  const { programs } = setup.places;
  const archive = readFileSync(file);
  if (sha256(archive) !== digest) throw new Error("The file does not have the checksum it should have. Nothing was changed.");
  mkdirSync(programs, { recursive: true, mode: 0o700 });
  const work = mkdtempSync(join(programs, ".download."));
  try {
    assertSpace(programs, archive.length);
    writeFileSync(join(work, "archive"), archive, { mode: 0o600 });
    await unpack(join(work, "archive"), work);
    return await install(setup, work, digest);
  } finally {
    rmSync(work, { recursive: true, force: true });
    try { rmdirSync(programs); } catch { /* Something is installed there. */ }
  }
}

export function update(setup: Setup): Promise<Said> {
  const { places, feed, node, background } = setup;
  if (feed === null) {
    const { current, previous } = inUse(places);
    // Somebody went back to it from a newer version, which is still here.
    if (current !== null && previous !== null && compareVersions(previous, current) > 0) return goBack(setup);
    return Promise.resolve(said("This is a private version of AgenC, so there is no update for it. Nothing was changed.",
      "The next version installs over it and keeps your wallet and its records."));
  }
  return locked(setup, async () => {
    const { current } = inUse(places);
    if (current === null) {
      return refused("This copy was not installed by the AgenC installer, so it cannot update itself. Install the newest version with:",
        "curl -fsSL https://get.agenc.ag/grok-bot.sh | sh");
    }
    const release = await readRelease(feed);
    if (compareVersions(release.version, current) <= 0) return said(`AgenC ${current} is the newest version. Nothing was changed.`);
    // Ask before the download. The switch asks again.
    const open = await background.open();
    if (open !== null) return sayOutcome({ kind: "open", open }, places);
    assertSpace(places.programs, release.file.size!);
    setup.tell(`Getting AgenC ${release.version}. This takes a minute.`);
    const work = mkdtempSync(join(places.programs, ".download."));
    try {
      const archive = join(work, "archive");
      const digest = await downloadArchive(feed, release, archive);
      await unpack(archive, work);
      const staged = join(work, PACKAGE_FOLDER);
      if (verifyPackage(staged) !== release.version) throw new Error("The download is another version. Nothing was changed.");
      try { await setup.tryParts(staged); }
      catch (error) {
        return sayOutcome({ kind: "back", to: release.version, current, why: (error as Error).message, ran: false, runs: false }, places);
      }
      placeVersion(places, staged, digest);
    } finally { rmSync(work, { recursive: true, force: true }); }
    const outcome = await changeVersion(places, background, release.version);
    if (outcome.kind !== "changed") return sayOutcome(outcome, places);
    linkCommand(places, node);
    return sayOutcome(outcome, places);
  });
}

/** Change to the other version that is kept, for example because the new one misses something. */
export function goBack(setup: Setup): Promise<Said> {
  const { places, background } = setup;
  return locked(setup, async () => {
    const { previous } = inUse(places);
    if (previous === null) return refused("There is no earlier version on this computer. Nothing was changed.");
    const broken = damage(places, previous);
    if (broken !== null) return refused(broken, "Nothing was changed.");
    const tools = await setup.tryParts(join(places.programs, previous));
    // It would ask for a passphrase that AgenC made itself and nobody was ever told.
    if (setup.keepsPassphrase() && !tools.includes(ANSWERS)) return refused(`AgenC ${previous} is from before a wallet could be decided about in the chat. It could not use the one that is here.`, "Nothing was changed.");
    return sayOutcome(await changeVersion(places, background, previous), places);
  });
}

/** The program goes, the wallet stays. With `anyway` also while a job, an order or a payment is open. */
export async function remove(setup: Setup, anyway = false): Promise<Said> {
  const { places, background } = setup;
  if (!existsSync(places.programs)) return said("AgenC is not installed on this computer. Nothing was changed.", ...walletLines(setup));
  const release = lockPrograms(places);
  try {
    await finishChange(places, background);
    const open = await stopForRemoval(places, background, anyway);
    if (open !== null) {
      return anyway ? refused(open, "Nothing was removed. Try again in a minute.") : refused(open, "Nothing was removed. Finish it first, or it can cost you money.",
        `To remove AgenC all the same, run: ${places.command} remove --with-open-work`);
    }
    const left = removePrograms(places);
    return said("AgenC was removed from this computer.", ...(left.length === 0 ? [] :
      [`These files in ${places.programs} are not from AgenC and were left alone: ${left.join(", ")}`]), ...walletLines(setup),
    "In Grok Bot, open Connect apps and remove the connector AgenC Market.");
  } finally { release(); }
}

function walletLines({ places: { state }, hasWallet }: Setup): string[] {
  if (hasWallet()) {
    return [`Your wallet was not deleted. It stays in ${state}`,
      "Install AgenC again to use it. It exists only on this computer unless you made a backup."];
  }
  return [existsSync(state) ? `No wallet was set up here. The folder ${state} stays.` : "There is no AgenC wallet on this computer."];
}

/** Undo or complete a change the computer cut off, before the background part starts. False while another change runs. */
export async function finish({ places, background }: Setup): Promise<boolean> {
  if (!existsSync(places.programs) || readStep(places) === null) return true;
  let release: () => void;
  try { release = lockPrograms(places); } catch { return false; }
  try { await finishChange(places, background); } finally { release(); }
  return true;
}
