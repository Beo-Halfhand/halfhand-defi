// "Payment history": who was paid, how much, when, the fee, and a Verify link.
// Readable without a wallet: these are public receipts anyone can check.
import { useEffect, useState } from "react";

import { plainError } from "../lib/errors";
import { publicWallet } from "../lib/people";
import { payday, type Payment } from "../lib/payday";
import { dateShort } from "../lib/schedule";
import { useSync } from "../lib/sync";
import { money } from "../lib/tokens";
import { Details, Notice, VerifyLink } from "../ui";

export default function History() {
  const [items, setItems] = useState<Payment[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    setErr(null);
    setItems(null);
    payday.history().then(setItems).catch((e) => {
      setErr(plainError(e));
      setItems([]);
    });
  };
  const { version } = useSync();
  useEffect(load, [version]);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Payment history</h2>
        <button className="btn btn-ghost btn-small" onClick={load}>Refresh</button>
      </div>
      <p className="muted">Every payment is a public receipt. Anyone can check it with Verify, no account needed.</p>
      {err && <Notice tone="error">{err}</Notice>}
      {items === null && <p className="muted">Loading…</p>}
      {items?.length === 0 && !err && <p className="muted">No payments yet.</p>}
      {items && items.length > 0 && (
        <ul className="history">
          <li className="history-head" aria-hidden>
            <span>Paid to</span><span>Amount</span><span>Date</span><span>Fee</span><span />
          </li>
          {items.map((p, i) => (
            <li key={(p.txHash || "ex") + i}>
              <span className="h-who mono" title={p.to}>{p.toName ?? publicWallet(p.to)}</span>
              <span className="h-amt">{money(p.amount, p.token)}</span>
              <span className="h-when muted">{dateShort(p.time)}</span>
              <span className="h-fee muted"><span className="h-label">Fee </span>{money(p.fee, p.token)}</span>
              <span className="h-verify">
                {p.txHash ? <VerifyLink txHash={p.txHash} /> : <span className="muted small">Example</span>}
              </span>
              {p.txHash && <Details txHash={p.txHash} rows={[["Paid to wallet", p.to]]} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
