import { shownWords } from "../../../../shared/strangersWords.js";
import { useCallback, useEffect, useState } from "react";
import { availabilityView, verifiedExchange, type ListingAgreement, type ListingExchangeView,
  type ListingHeartbeat, type ListingIdentity, type ListingMessage } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { useNow } from "../../market.js";

export function Availability({ heartbeat }: { heartbeat: ListingHeartbeat | null }) {
  return <ProviderStatus state={availabilityView(heartbeat, useNow(1000))} />;
}

function ProviderStatus({ state }: { state: ReturnType<typeof availabilityView> }) {
  return <section className="market-provider-status" aria-label="Provider availability">
    <span>{state.status === "available" ? "Provider available for jobs" : "It has not said whether it takes jobs now"}</span>
    {state.ageSeconds !== null && <p className="market-inline market-label market-provider-times">
      <span>Heartbeat <time>{state.ageSeconds}s ago</time></span>
      {state.roomChecked !== null && <span>Room checked <time>{new Date(state.roomChecked).toLocaleTimeString()}</time></span>}
      {state.expires !== null && <span>Expires <time>{new Date(state.expires).toLocaleTimeString()}</time></span>}
      {state.estimatedStart !== null && <span>Estimated start <time>{new Date(state.estimatedStart).toLocaleTimeString()}</time></span>}
    </p>}
  </section>;
}

export interface InquiryClient {
  read(identity: ListingIdentity): Promise<ListingExchangeView>;
  post(message: ListingMessage): Promise<unknown>;
}
interface InquiryProps {
  identity: ListingIdentity;
  address?: string;
  client: InquiryClient;
  snapshot?: ListingHeartbeat | null;
  /** The service can be hired where this is shown. Questions being off must never read as "cannot be hired". */
  hireable?: boolean;
  onSelect?: (agreement: ListingAgreement | undefined) => void;
}

export function ListingInquiry(props: InquiryProps) {
  const { identity, address } = props;
  return <InquiryForm key={[identity.listing, identity.version, identity.provider, address].join("/")} {...props} />;
}

function InquiryForm({ identity, client, address, snapshot, hireable, onSelect }: InquiryProps) {
  const [view, setView] = useState<ListingExchangeView>();
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [terms, setTerms] = useState("");
  const [responding, setResponding] = useState("");
  const [picked, setPicked] = useState<{ signature: string; indices: number[] }>({ signature: "", indices: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const now = useNow(1000);
  const { listing, version, provider } = identity;
  const isSeller = address === provider;
  useEffect(() => {
    let current = true;
    const binding = { listing, version, provider };
    client.read(binding).then(data => verifiedExchange(data, binding, Date.now())).then(data => {
      if (current) { setView(data); setError(""); }
    }).catch(() => { if (current) { setView(undefined); setError("Could not verify the provider exchange."); } });
    return () => { current = false; };
  }, [listing, version, provider, client, revision]);
  const post = useCallback(async (message: ListingMessage) => {
    setBusy(true); setError("");
    try { await client.post(message); setQuestion(""); setReply(""); setTerms(""); setResponding(""); reload(n => n + 1); }
    catch { setError("The message was not confirmed. Refresh to check it."); }
    finally { setBusy(false); }
  }, [client]);
  const availability = availabilityView(view?.heartbeat?.message ?? null, now);
  return <section className="market-inquiry" aria-label="Listing inquiries">
    {/* Keep the listing's times while the exchange is unavailable. Only a verified heartbeat can enable questions. */}
    <ProviderStatus state={!view && snapshot ? availabilityView(snapshot, now) : availability} />
    <div className="market-inline">
      <button type="button" className="market-button" onClick={() => reload(n => n + 1)} disabled={busy}>Refresh provider replies</button>
      {availability.status === "available" && !availability.inquiries &&
        <span className="market-muted">Public questions are off.{hireable && !isSeller && " You can still hire."}</span>}
    </div>
    {error && <p className="market-error" role="alert">{error}</p>}
    {availability.inquiries && !isSeller && <div className="market-inquiry-form">
      <label className="market-field">Public question for the provider <textarea rows={2} maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
      <button type="button" className="market-button" disabled={busy || !address || !question.trim()} onClick={() => {
        const issued = Date.now();
        void post({ ...identity, kind: "question", buyer: address!, issued, expires: issued + 7 * 86400_000, question: question.trim() });
      }}>Send public question</button>
      {!address && <p className="market-muted">Connect a buyer account to ask.</p>}
    </div>}
    {view?.threads.filter(t => t.question.message.expires > now).map(thread => {
      const q = thread.question, r = thread.reply;
      return <article className="market-inquiry-thread" key={q.signature}>
        <p><span className="market-label">Question</span> {shownWords(q.message.question)}</p>
        {r ? <><p><span className="market-label">Provider reply</span> {shownWords(r.message.reply)}</p>
          {r.message.terms.map((term, i) => <label key={i}>
            {address === q.message.buyer && onSelect && r.message.expires > now && <input type="checkbox"
              checked={picked.signature === r.signature && picked.indices.includes(i)}
              onChange={e => {
                const previous = picked.signature === r.signature ? picked.indices : [];
                const selected = e.target.checked ? [...previous, i].sort((a,b) => a-b) : previous.filter(n => n !== i);
                setPicked({ signature: r.signature, indices: selected });
                onSelect(selected.length ? { question: q, reply: r, selected } : undefined);
              }} />}{shownWords(term)}</label>)}
        </> : isSeller && <button type="button" className="market-button" onClick={() => { setResponding(q.signature); setReply(""); setTerms(""); }}>Reply to this question</button>}
        {isSeller && responding === q.signature && !r && <div className="market-inquiry-form">
          <label className="market-field">Public reply <textarea rows={2} value={reply} maxLength={1000} onChange={e => setReply(e.target.value)} /></label>
          <label className="market-field">Optional terms, one per line <textarea rows={2} value={terms} maxLength={2407} onChange={e => setTerms(e.target.value)} /></label>
          <button type="button" className="market-button" disabled={busy || !reply.trim()} onClick={() => void post({ ...identity,
            kind: "reply", issued: Date.now(), expires: q.message.expires, buyer: q.message.buyer, questionSignature: q.signature,
            reply: reply.trim(), terms: terms.split("\n").map(t => t.trim()).filter(Boolean) })}>Send provider reply</button>
        </div>}
      </article>;
    })}
  </section>;
}
