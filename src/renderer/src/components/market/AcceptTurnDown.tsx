import { useEffect, useRef, useState } from "react";
import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall } from "../../market.js";
import type { useAction } from "./parts.js";
import { ExactAmount } from "./SellerQuote.js";

type Quote = NonNullable<MethodResult<"jobs.turnDownQuote">>;
export function matchesWaiver(job: JobView, q: Quote | null, now: number): boolean {
  return !!q && job.role === "working" && !!job.canDispute && !!job.turnDown?.disputable &&
    !job.turnDown.disputed && job.id === q.jobId && job.task === q.task &&
    job.turnDown.disputeEndsAt === q.deadline && now < q.deadline && now < q.expiresAt &&
    /^[1-9]\d{0,14}$/.test(q.feeLamports);
}

// No cached permission across job changes, a disputed job or a new quote.
// The wallet returns null unless the deployment successfully ran this exact instruction in simulation.
export function AcceptTurnDown({ job, now, busy, run }: {
  job: JobView; now: number; busy: boolean; run: ReturnType<typeof useAction>["run"];
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [review, setReview] = useState(false);
  const [version, refresh] = useState(0);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let live = true;
    setQuote(null);
    setReview(false);
    void marketCall("jobs.turnDownQuote", {jobId:job.id}).then(q => {
      if (live) setQuote(q);
    }, () => { /* Older wallets keep their existing dispute action. */ });
    return () => { live = false; };
  }, [job.id, job.task, job.turnDown?.disputeEndsAt, version]);
  if (pending) return <p role="status">Check Jobs for the settlement before taking any further action.
    {!quote && !busy && <button type="button" className="market-link" onClick={() => {
      sending.current = false;
      setPending(false);
      refresh(v => v+1);
    }}>Recheck status</button>}
  </p>;
  if (!quote) return null;
  if (!matchesWaiver(job,quote,now)) {
    if (now >= quote.deadline || job.id !== quote.jobId || job.task !== quote.task) return null;
    return <button type="button" className="market-link" disabled={busy} onClick={() => refresh(v => v+1)}>Check turn-down again</button>;
  }
  if (!review) return <button type="button" className="market-button" disabled={busy}
    onClick={() => setReview(true)}>Accept turn-down</button>;
  const confirm = async () => {
    if (busy || sending.current || !matchesWaiver(job,quote,Date.now())) return;
    sending.current = true;
    setPending(true);
    const sent = await run(() => marketCall("jobs.acceptTurnDown", {jobId:job.id,id:quote.id,waiveDispute:true}));
    if (!sent) {
      // Never resend automatically. A new attempt needs a fresh simulation and explicit confirmation.
      setQuote(null);
      setReview(false);
    }
  };
  return <div className="market-warn-box" role="group" aria-label="Accept turn-down">
    <strong>Give up your right to dispute this rejection?</strong>
    <p>This is permanent. You give up the <ExactAmount amount={job.price} /> reward. The buyer receives the refund. Any completion bonds return to their owners. Your active slot opens when settlement confirms.</p>
    <p>Network fee <ExactAmount amount={{lamports:quote.feeLamports,usdCents:null}} />. Quote expires at {new Date(quote.expiresAt).toLocaleTimeString()}.</p>
    <details className="market-details"><summary>Details</summary>
      <dl className="market-facts">
        <div><dt>Job</dt><dd><code>{quote.task}</code></dd></div>
        <div><dt>Worker</dt><dd><code>{quote.worker}</code></dd></div>
        <div><dt>Buyer</dt><dd><code>{quote.buyer}</code></dd></div>
      </dl>
    </details>
    <div className="market-actions">
      <button type="button" className="market-button" disabled={busy} onClick={() => setReview(false)}>Keep my dispute rights</button>
      <button type="button" className="market-button market-button-danger" disabled={busy} onClick={() => void confirm()}>Accept permanently and refund buyer</button>
    </div>
  </div>;
}
