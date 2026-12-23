import type { ReactNode } from "react";

import type { LockedProviderKeys } from "../../../shared/market.js";
import { EARLIER_ENTRY_NOTE, TRY_ENTRY, TRYING_ENTRY, useEarlierEntry } from "../earlierEntry.js";

/** A saved provider key that does not open, on its provider's card. */
export function LockedKeyNotice({ name, locked, onOpened }: {
  readonly name: string;
  readonly locked: LockedProviderKeys;
  /** Read the saved keys again. The names that still do not open. */
  readonly onOpened: () => Promise<readonly string[]>;
}): ReactNode {
  const { busy, error, tryEntry } = useEarlierEntry(async (answer) =>
    (answer.opened > 0 ? await onOpened() : locked.names).includes(name) ? "That entry does not open this key." : null);
  return (
    <div className="prov-line prov-error prov-key-notice" role="status" title={name}>
      <span>
        The saved key does not open. Nothing was deleted. {locked.hints?.[name] ?? "You can save the key again with Update key."}
        {locked.earlierKey && ` ${EARLIER_ENTRY_NOTE}`}
        {error !== null && <strong role="alert"> {error}</strong>}
      </span>
      {locked.earlierKey && (
        <button type="button" className="btn-secondary" disabled={busy} onClick={tryEntry}>
          {busy ? TRYING_ENTRY : TRY_ENTRY}
        </button>
      )}
    </div>
  );
}
