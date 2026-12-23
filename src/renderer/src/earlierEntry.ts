import { useEffect, useRef, useState } from "react";
import type { EarlierKeyResult } from "../../shared/market.js";

/** On the button everywhere, and while macOS waits for the person's answer. */
export const TRY_ENTRY = "Try that entry";
export const TRYING_ENTRY = "Waiting for macOS…";

/** What the press means, said before macOS asks. */
export const EARLIER_ENTRY_NOTE =
  'An earlier version of AgenC may have locked it with another entry in your keychain, Chromium Safe Storage. AgenC can try that entry. macOS then asks if "security" may use it. Enter the password of your Mac and choose Allow.';

type Opened = Extract<EarlierKeyResult, { readonly ok: true }>;

/**
 * The one way the app tries the keychain entry an earlier AgenC may have sealed with (src/main/earlierKey.ts): when the
 * person presses a button for it, once for each press. `after` says what came of it for the place that asked: a line
 * to show there, or null when it opened.
 */
export function useEarlierEntry(after: (answer: Opened) => string | null | Promise<string | null>): {
  readonly busy: boolean;
  readonly error: string | null;
  readonly tryEntry: () => void;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const tryEntry = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let said: string | null;
    try {
      const answer = await window.agenc.openEarlierKey();
      said = answer.ok ? await after(answer) : answer.message;
    } catch {
      said = "That entry could not be tried. Nothing was changed.";
    }
    // What opened may have taken the place that asked away with it.
    if (!alive.current) return;
    setError(said);
    setBusy(false);
  };
  return { busy, error, tryEntry: () => void tryEntry() };
}
