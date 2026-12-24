import { servicePidFile } from "../../vendor/agenc-wallet/service-lock.js";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readdirSync, renameSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WAITING_FOR_WALLET, type WaitingDecision } from "../../shared/market.js";
import { compareVersions, isValidVersion } from "../updateManifest.js";

export const HANDOVER_WORDS = {
  restoreConsent: "Open Market to review the restored work and approve this device.",
  checking: "Checking Market for paid jobs.",
  working: "Waiting for a paid job to finish.",
  decision: "A paid job needs your decision. Open Jobs in Market to submit it or give it back.",
  deciding: WAITING_FOR_WALLET,
  lost: "Market did not answer. Check Jobs or USDC credits on Home before trying again.",
  switching: "Market is switching. Nothing was sent. Reopen the job or credit and try again.",
  tooOld: "The previous version of Market cannot verify this decision. Finish paid work in Jobs and try again after the update.",
  submitting: "Submitting the paid job.",
  releasing: "Giving back the paid job.",
  correcting: "The agent is correcting the paid job.",
  sending: "Waiting for the network to confirm a paid job.",
  refund: "Waiting for a job claim to be given back.",
  unknown: "Market could not confirm whether a paid job is open.",
  offlineJob: "Switch Market to real money to finish the saved job. Then try the update again.",
  offline: "Switch Market to real money to check saved jobs. Then try the update again.",
  older: "Waiting for the previous version to finish its paid jobs.",
  probing: "The Market check did not finish. Desktop will retry.",
  unsupported: "The bundled Market service lacks update-status. Install a Desktop build with an updated one.",
  stopping: "Waiting for Market to stop.",
} as const;

export type ClaimStatus = "restoreConsent" | "idle" | "older" | "working" | "decision" | "deciding" | "sending" | "refund" | "submitting" | "releasing" | "correcting" | "unknown";

/** The wallet publishes each new claim before checking for this file. It clears a
 * claim only after the terminal journal write. A crashed Desktop's PID stops holding it. */
export function holdNewClaims(data: string): () => void {
  const dir = join(data, "update-handover");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `hold-${process.pid}-${randomUUID()}`);
  writeFileSync(file, "", { mode: 0o600 });
  return () => rmSync(file, { force: true });
}

/** The first Desktop to acquire this profile's single-instance lock owns all future holds. */
export function clearPreviousHolds(data: string): void {
  const dir = join(data, "update-handover");
  const names = readdirSyncOrMissing(dir);
  for (const name of names) {
    if (/^hold-[1-9]\d*-[a-zA-Z0-9-]+$/.test(name)) rmSync(join(dir, name), { force: true });
  }
}

function readdirSyncOrMissing(dir: string): string[] {
  try { return readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const DECISION = /^decision-(\d+-\d+)-[a-f0-9]{64}$/;

const ACTIONS = new Map([
  ["jobs.approve", "Payment"], ["jobs.refund", "Refund"], ["jobs.askChanges", "Change request"],
  ["jobs.acceptTurnDown","Accept turn-down"], ["jobs.dispute", "Dispute"], ["jobs.draftReview", "Review draft"], ["jobs.ratingQuote", "Rating cost"],
  ["jobs.confirmReview", "Review"], ["change", "Change request"], ["reject", "Turn-down"], ["dispute", "Dispute"],
  ["jobs.quoteContest", "Contest costs"], ["jobs.decideContest", "Contest decision"],
  ["wallet.creditQuote", "USDC credit quote"], ["wallet.confirmTransfer", "USDC credit"],
]);

/** Details live outside jobs. Only an existing decision link can put a row on screen.
 * The link shares the owner's timestamps, so it cannot tell us when this action started. */
export function waitingDecisions(data: string, generation: string): WaitingDecision[] {
  const dir = join(data, "update-handover");
  const waits: WaitingDecision[] = [];
  try {
    for (const name of readdirSync(join(dir, "jobs"))) {
      if (DECISION.exec(name)?.[1] !== generation) continue;
      try {
        const path = join(dir, name + ".json");
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 2048) throw new Error();
        const { method, jobId, since } = JSON.parse(readFileSync(path, "utf8"));
        const action = ACTIONS.get(method);
        if (!action || !Number.isSafeInteger(since) || since <= 0 || since > 8_640_000_000_000_000) throw new Error();
        const job = typeof jobId === "string" && jobId.length <= 160 &&
          name.endsWith(createHash("sha256").update("job:" + jobId).digest("hex"));
        waits.push({ action, since, ...(job && { jobId }) });
      } catch {
        waits.push({ action: "Market decision", since: null });
      }
    }
  } catch { /* The handover itself treats an unreadable journal as unknown. */ }
  return waits;
}

// A wallet seeds a fresh jobs directory before publishing its owner. Link that
// owner before dispatch. A lost socket or Desktop crash must not clear the link.
// Only the answer or the end of this generation releases the decision.
export function holdDecision(data: string, generation: string, key: string, method: string): () => void {
  const dir = join(data, "update-handover");
  const digest = createHash("sha256").update(key).digest("hex");
  const name = `decision-${generation}-${digest}`;
  const file = join(dir, "jobs", name);
  const details = join(dir, name + ".json");
  linkSync(join(dir, "owner"), file);
  const done = () => {
    try {
      rmSync(file, { force: true });
      rmSync(details, { force: true });
    } catch { /* The answer still belongs to the caller. */ }
  };
  try {
    const live = paidClaims(data);
    if (live.generation !== generation || live.status === "unknown" || live.retiring || registration(data).retiring)
      throw new Error("Wallet changed before decision.");
  } catch (error) { done(); throw error; }
  try {
    rmSync(details, { force: true });
    const jobId = key.startsWith("job:") && key.length <= 164 ? key.slice(4) : undefined;
    const temp = details + "." + randomUUID();
    const record = { method: ACTIONS.has(method) ? method : "jobs.confirmReview", jobId, since: Date.now() };
    writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" });
    try { renameSync(temp, details); }
    catch { rmSync(temp, { force: true }); }
  } catch { /* A missing display record never releases the hold. */ }
  return done;
}

function jobStatus(dir: string, generation?: string): ClaimStatus {
  const jobs = join(dir, "jobs");
  const states: string[] = [];
  let deciding = false;
  for (const file of readdirSync(jobs)) {
    const decision = DECISION.exec(file);
    if (decision) {
      if (decision[1] === generation) deciding = true;
      continue;
    }
    try { states.push(readFileSync(join(jobs, file), "utf8")); }
    catch (error) {
      // A claim finished between the directory read and the file read.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (states.length === 0) return deciding ? "deciding" : "idle";
  for (const status of ["restoreConsent", "decision", "submitting", "releasing", "correcting", "sending", "refund", "working"] as const) {
    if (states.includes(status)) return status;
  }
  return "unknown";
}

export function onlySavedDecisions(data: string): boolean {
  const jobs = join(data, "update-handover", "jobs");
  return readdirSync(jobs).every(file => DECISION.test(file) || ["decision", "restoreConsent"].includes(readFileSync(join(jobs, file), "ascii")));
}

/** The service releases its lock only after its workers have stopped. */
export function liveService(data: string): number | null {
  try {
    const pid = Number(readFileSync(servicePidFile(data), "ascii"));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Unreadable wallet process.");
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return null;
    // A lock directory without its PID may still be acquiring ownership.
    if (code === "ENOENT" && !lstatSync(join(data, "service.lock"), { throwIfNoEntry: false })) return null;
    throw error;
  }
}

/** A stopped process can still owe a delivery on its next start. */
export function inactiveClaims(data: string): ClaimStatus | "offline" {
  try {
    if (liveService(data) !== null) return "unknown";
  } catch { return "unknown"; }
  try {
    // A previous wallet or a backup may have replaced a journal since the last run.
    // Only the wallet's offline reader interprets worker journals.
    if (readdirSyncOrMissing(join(data, "earn")).some(name => name.startsWith("agent_"))) return "offline";
    // Only trust a fully seeded generation. An interrupted migration can leave an empty jobs directory.
    lstatSync(join(data, "update-handover", "owner"));
    return jobStatus(join(data, "update-handover"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unknown";
    return "idle";
  }
}

/** Keep an already dispatched stop fenced even if its Desktop dies. A new service gets a new inode. */
export function retireWallet(data: string, generation: string): () => void {
  const dir = join(data, "update-handover");
  const file = join(dir, "retiring-" + generation);
  let created = false;
  try { linkSync(join(dir, "owner"), file); created = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const undo = () => { if (created) rmSync(file, { force: true }); };
  try {
    const target = lstatSync(file, { bigint: true });
    const final = paidClaims(data);
    if (target.dev + "-" + target.ino !== generation || final.generation !== generation || final.status !== "idle") {
      throw new Error("Wallet changed before stop.");
    }
  } catch (error) { undo(); throw error; }
  return undo;
}

export function paidClaims(data: string): { status: ClaimStatus; pid?: number; generation?: string; retiring?: boolean } {
  const dir = join(data, "update-handover");
  try {
    const owner = lstatSync(join(dir, "owner"), { bigint: true });
    const current = () => {
      const service = lstatSync(servicePidFile(data), { bigint: true });
      return owner.isFile() && service.isFile() && service.ino !== 0n && service.ino === owner.ino && service.dev === owner.dev;
    };
    if (!current()) return { status: "older" };
    const pid = Number(readFileSync(join(dir, "owner"), "ascii"));
    if (!Number.isSafeInteger(pid) || pid <= 0) return { status: "unknown" };
    const generation = owner.dev + "-" + owner.ino;
    let status: ClaimStatus;
    try { status = jobStatus(dir, generation); } catch { status = "unknown"; }
    const retiring = lstatSync(join(dir, "retiring-" + generation), { throwIfNoEntry: false }) !== undefined;
    return current() ? { status, pid, generation, retiring } : { status: "unknown" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "older" };
  }
  return { status: "unknown" };
}

export function serviceGeneration(data: string): { pid: number; generation: string } | null {
  const pid = liveService(data);
  if (!pid) return null;
  const st = lstatSync(servicePidFile(data), { bigint: true });
  return { pid, generation: st.dev + "-" + st.ino };
}

// A release cannot know a future wallet's socket name. Leave a display label
// after authentication. Linking the owner prevents PID or inode reuse from
// carrying the label over to a replacement. No label grants access to a socket.
export function labelWallet(data: string, generation: string, digest: string, version?: string): void {
  if (!isValidVersion(version) || !/^[a-f0-9]{64}$/.test(digest)) return;
  const dir = join(data, "update-handover");
  const file = join(dir, `wallet-${digest}-${version}`);
  try {
    if (paidClaims(data).generation !== generation) return;
    const old = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (old && old.dev + "-" + old.ino === generation) return;
    if (old?.isFile()) rmSync(file);
    linkSync(join(dir, "owner"), file);
    const link = lstatSync(file, { bigint: true });
    if (link.dev + "-" + link.ino !== generation) rmSync(file);
  } catch { /* Optional evidence for a later downgrade. */ }
}

export function newerWallet(data: string, version?: string): string | undefined {
  if (!isValidVersion(version)) return;
  const dir = join(data, "update-handover");
  try {
    const live = serviceGeneration(data);
    if (!live || paidClaims(data).generation !== live.generation) return;
    // Two Desktop releases can ship the same program. Keep the highest
    // authenticated version attached to this exact wallet generation.
    let newest: string | undefined;
    for (const name of readdirSync(dir)) {
      const [, release] = /^wallet-[a-f0-9]{64}-(.+)$/.exec(name) ?? [];
      if (!isValidVersion(release) || compareVersions(release, newest ?? version) <= 0) continue;
      const link = lstatSync(join(dir, name), { bigint: true, throwIfNoEntry: false });
      if (link?.isFile() && link.dev + "-" + link.ino === live.generation) newest = release;
    }
    if (serviceGeneration(data)?.generation === live.generation) return newest;
  } catch { /* Unknown or stale. Use only the normal, pinned sockets. */ }
}

interface Registration {
  suffix: string;
  retiring?: { pid: number; generation: string; next: string };
  abandoned?: string;
}

export function registration(data: string): Registration {
  try {
    const row: Registration = JSON.parse(readFileSync(join(data, "update-handover", "registration.json"), "utf8"));
    const suffix = (s: unknown) => s === "" || (typeof s === "string" && /^-[a-f0-9-]{36}$/.test(s));
    if (!suffix(row.suffix) || (row.abandoned !== undefined && !suffix(row.abandoned)) ||
        (row.retiring && (!suffix(row.retiring.next) || !row.retiring.next || !/^\d+-\d+$/.test(row.retiring.generation) ||
        !Number.isSafeInteger(row.retiring.pid) || row.retiring.pid < 1))) throw new Error("Unreadable wallet registration.");
    return row;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { suffix: "" };
    throw error;
  }
}

function saveRegistration(data: string, row: Registration): void {
  const file = join(data, "update-handover", "registration.json");
  writeFileSync(file + ".next", JSON.stringify(row), { mode: 0o600, flush: true });
  renameSync(file + ".next", file);
}

export function retiringRegistration(data: string, pid: number, generation: string): void {
  const row = registration(data);
  if (row.retiring?.generation === generation && row.retiring.pid === pid) return;
  saveRegistration(data, { suffix: row.suffix, retiring: { pid, generation, next: "-" + randomUUID() } });
}

/** Leave the exited registration alone. Even a later stop by name could reach a successor. */
export function rotateEmptyRegistration(data: string, expectedSuffix: string): void {
  const prior = registration(data);
  if (prior.retiring || prior.suffix !== expectedSuffix) throw new Error("The wallet registration changed.");
  mkdirSync(join(data, "update-handover"), { recursive: true, mode: 0o700 });
  saveRegistration(data, { suffix: "-" + randomUUID(), abandoned: prior.suffix });
}

/** Only collect a manager registration after its paid process exited. Its name is never reused. */
export function rotateRegistration(data: string): void {
  const row = registration(data);
  if (row.retiring && liveService(data) === null)
    saveRegistration(data, { suffix: row.retiring.next, abandoned: row.suffix });
}

export function collectedRegistration(data: string, suffix: string): void {
  const row = registration(data);
  if (row.abandoned === suffix) { delete row.abandoned; saveRegistration(data, row); }
}

export function cancelRegistration(data: string, generation: string): void {
  const row = registration(data);
  if (row.retiring?.generation === generation) saveRegistration(data, { suffix: row.suffix });
}
