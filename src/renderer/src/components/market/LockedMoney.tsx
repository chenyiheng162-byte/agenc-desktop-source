import { useState } from "react";
import type { MarketLocked } from "../../../../shared/market.js";
import { EARLIER_ENTRY_NOTE, TRY_ENTRY, TRYING_ENTRY, useEarlierEntry } from "../../earlierEntry.js";
import { RestoreBackup } from "./RestoreBackup.js";

/** Market while the key to the money does not open: the ways back in. A backup needs no key of this computer's. */
export function LockedMoney({ locked, retry, onNotice, refresh }: {
  readonly locked: MarketLocked;
  readonly retry: () => void;
  readonly onNotice: (text: string) => void;
  readonly refresh: () => void;
}) {
  const [restoring, setRestoring] = useState(false);
  const { busy, error, tryEntry } = useEarlierEntry((answer) => {
    refresh();
    if (answer.wallet === "opened") {
      onNotice("The key to your money opens again. Save a backup on Home, so that you have a second way in.");
      return null;
    }
    return answer.opened > 0 ? "That entry opened other saved keys, but not the key to your money." : "That entry does not open the key to your money.";
  });
  if (restoring) return <RestoreBackup holdsMoney={false} onNotice={onNotice} refresh={refresh} onClose={() => setRestoring(false)} />;
  return (
    <>
      {locked.earlierKey && <p>{EARLIER_ENTRY_NOTE}</p>}
      {error !== null && <p className="market-error" role="alert">{error}</p>}
      <div className="market-actions">
        {locked.earlierKey && (
          <button type="button" className="market-button market-button-primary" disabled={busy} onClick={tryEntry}>
            {busy ? TRYING_ENTRY : TRY_ENTRY}
          </button>
        )}
        <button type="button" className="market-button" disabled={busy} onClick={() => setRestoring(true)}>Restore a backup</button>
        <button type="button" className="market-button" disabled={busy} onClick={retry}>Try again</button>
      </div>
    </>
  );
}
