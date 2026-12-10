// "My pay": what I've earned and the Claim button. The payee's screen.
import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { claimCostText } from "../lib/claimText";
import { plainError } from "../lib/errors";
import { demoMode, payday, type MyPay } from "../lib/payday";
import { shortAddress } from "../lib/people";
import { dateShort } from "../lib/schedule";
import { useSync } from "../lib/sync";
import { money } from "../lib/tokens";
import { Notice, SwitchAccountsHelp, useAction } from "../ui";

export default function MyPayScreen({ conn }: { conn: Connected | null }) {
  const [pay, setPay] = useState<MyPay | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const { blocked, label, run, result } = useAction("Paid. The money is in your wallet, and the payment is in Payment history.");
  const { version } = useSync();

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
  }, [conn, version]);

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
      {loading && !pay && <p className="muted">Looking up your pay…</p>}
      {loadErr && <Notice tone="error">{loadErr}</Notice>}
      {!loading && !loadErr && !pay && conn && (
        <>
          <p data-testid="not-on-payroll">
            This wallet (<span className="mono">{shortAddress(conn.address)}</span>) isn't on any payroll. If you're paid to it, send this address to
            whoever pays you. If you're paid to another account, switch to it.
          </p>
          <SwitchAccountsHelp />
        </>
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
        disabled={blocked || loading || !pay || pay.ready === 0n}
        onClick={() => run(async () => {
          if (!conn) throw new Error("Connect your wallet first.");
          return payday.claim(conn.wallet);
        })}
      >
        {label("Claim my pay")}
      </button>
      {result}
    </section>
  );
}
