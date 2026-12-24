/**
 * What a person was told of each question that is still open, so that their yes counts after a sleep, a restart or an update
 * too. It holds a digest, amounts and a time for one conversation and one question, no words and no secret. A file that is
 * damaged, of another version or not ours alone counts as none: then the question comes once more.
 */
import type { Amount } from "../contract.js";
import { readWhole, writeWhole } from "./lines.js";

/** What the person heard of one request, with the most it can cost, and when. */
export interface Told { fingerprint: string; costs: Amount[]; at: number }

const sound = (row: unknown): row is [string, Told] => {
  const [name, told] = Array.isArray(row) ? row as [unknown, Partial<Told> | undefined] : [];
  return typeof name === "string" && typeof told?.fingerprint === "string" && Number.isFinite(told.at) && Array.isArray(told.costs) &&
    told.costs.every(cost => (cost?.asset === "USDC" || cost?.asset === "SOL") && typeof cost.units === "string" && /^\d+$/.test(cost.units));
};

export function readTold(file: string): [string, Told][] {
  try {
    const kept = readWhole<{ v?: unknown; told?: unknown }>(file);
    return kept?.v === 1 && Array.isArray(kept.told) && kept.told.every(sound) ? kept.told : [];
  } catch { return []; }
}
export function writeTold(file: string, told: readonly [string, Told][]): void {
  // On a full disk the program still knows it. Only after a restart the question comes once more.
  try { writeWhole(file, JSON.stringify({ v: 1, told }) + "\n"); } catch { /* as above */ }
}
