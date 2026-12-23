/**
 * For tests only: a bot's home as a restore leaves it, or as a computer brings it back that is older. The keys and files of a
 * restore are in setup.test.ts: practice money, which the local chain has, cannot be backed up. So its marks are put into the
 * wallet's records here, as business-backup.ts (pauseRestoredBusiness) and owner-restore.ts do it. The wallet service must not run.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotHome } from "../../testing/world.js";
import { Home } from "../home.js";
import { noteRestore } from "../restored.js";

interface Records {
  agents: Record<string, { earn: { enabled: boolean }; standing?: unknown }>;
  businessRecovery?: unknown;
  restoredOrders?: unknown;
}

export function markRestored({ paths, config }: BotHome, now: number): void {
  const file = join(paths.wallet, "practice", "state.json");
  const records = JSON.parse(readFileSync(file, "utf8")) as Records;
  const agent = records.agents[config.agentId]!;
  agent.earn.enabled = false;
  delete agent.standing;
  records.businessRecovery = { restoredAt: now, requiresConsent: true, sellers: [config.agentId] };
  records.restoredOrders = { since: now };
  writeFileSync(file, JSON.stringify(records));
  noteRestore(new Home(paths), now, now - 60_000);
}

/** The home as it is now, with its private folders. What comes back puts it there again, and everything since then is lost. */
export function keepHome({ paths }: BotHome, copy: string): () => void {
  execFileSync("cp", ["-a", paths.home, copy]);
  return () => {
    rmSync(paths.home, { recursive: true });
    execFileSync("cp", ["-a", copy, paths.home]);
  };
}
