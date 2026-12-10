import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { plainError } from "../lib/errors";
import { ada } from "../lib/format";
import { payday, type Earnings } from "../lib/payday";
import { Notice, useAction } from "../ui";

export default function PayeeScreen({ conn }: { conn: Connected | null }) {
  const [earn, setEarn] = useState<Earnings | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { busy, run, result } = useAction();

  useEffect(() => {
    if (!conn) { setEarn(null); return; }
    setLoading(true); setLoadErr(null);
    payday.earnings(conn.address).then(setEarn).catch((e) => setLoadErr(plainError(e))).finally(() => setLoading(false));
  }, [conn]);

  if (!conn) return <section className="card"><h2>Your pay</h2><p className="muted">Connect the wallet you're paid to, to see what you've earned.</p></section>;

  const net = earn ? earn.claimable - earn.fee : 0n;

  return (
    <section className="card">
      <h2>Your pay</h2>
      {loading && <p className="muted">Looking up your payroll…</p>}
      {loadErr && <Notice tone="error">{loadErr}</Notice>}
      {!loading && !loadErr && !earn && (
        <p className="muted">This wallet isn't on any Payday payroll yet. Ask your team to add this address.</p>
      )}
      <dl className="stats">
        <div><dt>Earned so far</dt><dd>{ada(earn?.earned ?? 0n)}</dd></div>
        <div><dt>Already claimed</dt><dd>{ada(earn?.claimed ?? 0n)}</dd></div>
        <div className="stat-main"><dt>Ready to claim</dt><dd>{ada(earn?.claimable ?? 0n)}</dd></div>
      </dl>
      {earn && earn.claimable > 0n && (
        <p className="muted small">
          A protocol fee of {(earn.feeBps / 100).toFixed(2)}% ({ada(earn.fee)}) comes out of this claim. You receive {ada(net)}, less the network fee.
        </p>
      )}
      <button
        className="btn btn-primary btn-wide"
        disabled={busy || !earn || earn.claimable === 0n}
        onClick={() => run(() => payday.claim(conn.wallet))}
      >
        {busy ? "Waiting for wallet…" : "Claim"}
      </button>
      {result}
    </section>
  );
}
