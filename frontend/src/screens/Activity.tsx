import { useEffect, useState } from "react";

import { plainError } from "../lib/errors";
import { ada } from "../lib/format";
import { payday, type ActivityItem } from "../lib/payday";
import { Notice, TxLink } from "../ui";

const LABEL: Record<ActivityItem["kind"], string> = {
  claim: "Claim", fee: "Protocol fee", "top-up": "Top up", create: "Treasury created", payee: "Payroll change",
};

export default function Activity() {
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => { setErr(null); setItems(null); payday.activity().then(setItems).catch((e) => { setErr(plainError(e)); setItems([]); }); };
  useEffect(load, []);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Activity</h2>
        <button className="btn btn-ghost" onClick={load}>Refresh</button>
      </div>
      <p className="muted">Recent claims and protocol fees. Each links to the Preprod explorer.</p>
      {err && <Notice tone="error">{err}</Notice>}
      {items === null && <p className="muted">Loading…</p>}
      {items?.length === 0 && !err && <p className="muted">No activity yet.</p>}
      {items && items.length > 0 && (
        <ul className="activity">
          {items.map((it) => (
            <li key={it.txHash + it.kind}>
              <span className={`pill pill-${it.kind}`}>{LABEL[it.kind]}</span>
              <span className="amt">{ada(it.lovelace)}</span>
              <time className="muted small">{new Date(it.time).toLocaleString()}</time>
              <TxLink hash={it.txHash} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
