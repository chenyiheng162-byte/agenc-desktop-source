import type { ReactNode } from "react";
import { EARLIER_ENTRY_NOTE, TRY_ENTRY, TRYING_ENTRY, useEarlierEntry } from "../../earlierEntry.js";

/** Under a saved value of Settings > Market that does not open: the keychain entry that can be tried for it. */
export function LockedSetting({ onOpened }: {
  /** Read the row again. Whether its value opens now. */
  readonly onOpened: () => Promise<boolean>;
}): ReactNode {
  const { busy, error, tryEntry } = useEarlierEntry(async (answer) =>
    answer.opened > 0 && await onOpened() ? null : "That entry does not open it.");
  return (
    <>
      <p className="setting-desc">{EARLIER_ENTRY_NOTE}</p>
      {error !== null && <p className="settings-feedback is-error" role="alert">{error}</p>}
      <div className="setting-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={tryEntry}>{busy ? TRYING_ENTRY : TRY_ENTRY}</button>
      </div>
    </>
  );
}
