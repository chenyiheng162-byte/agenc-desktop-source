import type { ContestStakeQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import { ExactAmount } from "./SellerQuote.js";

export function ContestStake({ quote: q, onRetire, receipt }: { quote: ContestStakeQuote; onRetire: (id: string) => void;
  receipt?: { signature: string; state: string; actualCreditLamports: string | null } }) {
  return <section aria-label="Contest registration"><h3>Contest registration</h3>
    <p>{q.registration}</p><p>Retirement permanently ends this identity. {q.reusedRegistration ? "This contest reused an existing registration." : ""}</p>
    <p>Linked contests {q.sharedJobs.join(", ")}.</p>
    <dl className="market-costs"><div><dt>Reusable stake</dt><dd><ExactAmount amount={q.stake}/></dd></div>
      <div><dt>Permanent account rent</dt><dd><ExactAmount amount={q.retainedRent}/></dd></div>
      <div><dt>Your balance receives</dt><dd><ExactAmount amount={q.credit}/></dd></div>
      <div><dt>Network fee</dt><dd><ExactAmount amount={q.fee}/></dd></div>
      <div><dt>Net change</dt><dd><ExactAmount amount={q.netCredit}/></dd></div>
      <div><dt>Recipient</dt><dd style={{ overflowWrap: "anywhere" }}>{q.authority}</dd></div></dl>
    <p>Quote expires {new Date(q.expiresAt).toLocaleString()}.</p>
    {receipt ? <p role="status">{receipt.state}. {receipt.actualCreditLamports === null ? "Waiting for the credited amount." :
      <>Credited <ExactAmount amount={receipt.actualCreditLamports === q.credit.lamports ? q.credit :
        { lamports: receipt.actualCreditLamports, usdCents: null }}/>.</>} Receipt {receipt.signature}</p> :
      q.obligations.length ? <p>{q.obligations.join(". ")}</p> : <button disabled={Date.now() >= q.expiresAt} onClick={() => onRetire(q.id)}>Retire identity and return stake</button>}
  </section>;
}
