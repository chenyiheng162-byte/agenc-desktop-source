/**
 * A change request, a turn-down or a dispute publishes its note and files, also on a job whose own files are private.
 * The wallet sends such a decision only once the person has said so here (`notesNeedConsent`).
 */
export function PublicNoteConsent({ agreed, disabled, onChange }: {
  agreed: boolean; disabled: boolean; onChange: (agreed: boolean) => void;
}) {
  return <label data-market-public-note="">
    <input type="checkbox" checked={agreed} disabled={disabled} onChange={event => onChange(event.target.checked)} />{" "}
    Anybody can read this note and the files with it, also when the job’s own files are private. I put nothing private in them.
  </label>;
}
