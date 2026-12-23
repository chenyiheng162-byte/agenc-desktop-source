import { useState } from "react";

/** A file this screen read in parts and checked. */
export interface ReadFile { readonly name: string; readonly bytes: Uint8Array }

/** Saves a checked file through the app, which asks where and marks it the way the system marks a download. */
export function SaveReadFile({ file }: { readonly file: ReadFile }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = (): void => {
    setSaving(true);
    void window.agenc.marketSaveReadFile(file.name, file.bytes).then((result) => {
      if (result.ok) setSaved(`Saved to ${result.path}`);
      else if (!result.cancelled) setSaved(result.message);
    }, () => setSaved("The file could not be saved there.")).finally(() => setSaving(false));
  };
  return <span>
    <button type="button" className="market-link" disabled={saving} onClick={save}>Save verified {file.name}</button>
    {saved !== null && <small className="market-muted" role="status"> {saved}</small>}
  </span>;
}
