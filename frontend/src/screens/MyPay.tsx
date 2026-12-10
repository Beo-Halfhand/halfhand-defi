// "My pay": what I've earned and the Claim button. The payee's screen.
import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { claimCostText } from "../lib/claimText";
import { plainError } from "../lib/errors";
import { demoMode, payday, type MyPay } from "../lib/payday";
import { dateShort } from "../lib/schedule";
import { money } from "../lib/tokens";
import { Notice, useAction } from "../ui";

export default function MyPayScreen({ conn }: { conn: Connected | null }) {
  const [pay, setPay] = useState<MyPay | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { busy, run, result } = useAction("Paid. The money is in your wallet, and the payment is in Payment history.");

  useEffect(() => {
    if (!conn && !demoMode) {
      setPay(null);
      return;
    }
    setLoading(true);
    setLoadErr(null);
    payday.myPay(conn?.wallet ?? null)
      .then(setPay)
      .catch((e) => setLoadErr(plainError(e)))
      .finally(() => setLoading(false));
  }, [conn]);

  if (!conn && !demoMode)
    return (
      <section className="card">
        <h2>My pay</h2>
        <p className="muted">Connect the wallet you get paid to, and you'll see what you've earned here.</p>
      </section>
    );

  return (
    <section className="card">
      <h2>My pay</h2>
      {pay && <p className="muted">From {pay.payrollName}</p>}
      {loading && <p className="muted">Looking up your pay…</p>}
      {loadErr && <Notice tone="error">{loadErr}</Notice>}
      {!loading && !loadErr && !pay && (
        <p className="muted">You're not on a payroll yet. Send your wallet address to whoever pays you.</p>
      )}
      {pay && (
        <>
          <div className="ready">
            <span className="muted">Ready to claim</span>
            <strong>{money(pay.ready, pay.token)}</strong>
          </div>
          <dl className="stats">
            <div><dt>Earned so far</dt><dd>{money(pay.earned, pay.token)}</dd></div>
            <div><dt>Already paid to you</dt><dd>{money(pay.paid, pay.token)}</dd></div>
            <div><dt>Next payday</dt><dd>{pay.nextPayday ? dateShort(pay.nextPayday) : "None scheduled"}</dd></div>
          </dl>
          {pay.waitingForFunds && (
            <Notice tone="warn">Part of your pay is waiting for your team to add funds. You can claim what's ready now, and the rest once they do.</Notice>
          )}
          {pay.ready > 0n && (
            <p className="muted small">
              {claimCostText({ ready: money(pay.ready, pay.token), fee: money(pay.fee, pay.token), feeBps: pay.feeBps, feeUnits: pay.fee, feeAda: pay.feeAda })}
            </p>
          )}
        </>
      )}
      <button
        className="btn btn-primary btn-wide"
        disabled={busy || !pay || pay.ready === 0n}
        onClick={() => run(async () => {
          if (!conn) throw new Error("Connect your wallet first.");
          return payday.claim(conn.wallet);
        })}
      >
        {busy ? "Check your wallet…" : "Claim my pay"}
      </button>
      {result}
    </section>
  );
}
