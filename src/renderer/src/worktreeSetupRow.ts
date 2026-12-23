import type { GitSetupState } from "../../shared/gitPanel.js";

/** The setup script's row in Settings: the saved path (null: not read yet) and what the person typed. */
export interface SetupRow {
  readonly saved: string | null;
  readonly draft: string;
}

export const UNREAD_SETUP_ROW: SetupRow = { saved: null, draft: "" };

/** The row after another read. A path the person typed and has not saved yet stays as it is. */
export function readSetupRow(row: SetupRow, setup: Pick<GitSetupState, "script">): SetupRow {
  const typed = row.saved !== null && row.draft.trim() !== row.saved;
  return { ...savedSetupRow(setup), ...(typed ? { draft: row.draft } : {}) };
}

/** The row after a save, which shows what was saved. */
export function savedSetupRow(setup: Pick<GitSetupState, "script">): SetupRow {
  const saved = setup.script ?? "";
  return { saved, draft: saved };
}

/** Whether Save has something to do. */
export function canSaveSetup(row: SetupRow): boolean {
  return row.saved !== null && row.draft.trim() !== row.saved;
}
