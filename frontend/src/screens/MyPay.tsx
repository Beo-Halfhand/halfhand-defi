// "My pay": a team member's screen. What's ready to collect, what they've
// earned, the Collect button, and their paydays as a calendar file.
import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { claimCostText, lowAdaText } from "../lib/claimText";
import { plainError } from "../lib/errors";
import { download, memberPaydays } from "../lib/ics";
import { demoMode, payday, type MyPay } from "../lib/payday";
import { cadence, dayLabel } from "../lib/schedule";
import { useSync } from "../lib/sync";
import { dollarTag, money } from "../lib/tokens";
import { CopyButton, Notice, SwitchAccountsHelp, Tile, useAction } from "../ui";

export default function MyPayScreen({ conn, lovelace = null }: { conn: Connected | null; lovelace?: bigint | null }) {
  const [pays, setPays] = useState<MyPay[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const { version } = useSync();

  useEffect(() => {
    if (!conn && !demoMode) {
      setPays(null);
      return;
    }
    setLoading(true);
    setLoadErr(null);
    payday
      .myPays(conn?.wallet ?? null)
      .then(setPays)
      .catch((e) => setLoadErr(plainError(e)))
      .finally(() => setLoading(false));
  }, [conn, version, again]);

  if (!conn && !demoMode)
    return (
      <section className="card">
        <h2>My pay</h2>
        <p className="muted">Connect the wallet you get paid to, and you'll see what you've earned here.</p>
      </section>
    );

  if (!pays || pays.length === 0)
    return (
      <section className="card">
        <h2>My pay</h2>
        {loading && <p className="muted">Looking up your pay…</p>}
        {/* A failed first read gets a way to read again (review L3, 12-12). */}
        {loadErr && (
          <Notice tone="error">
            {loadErr}{" "}
            <button type="button" className="btn btn-small" onClick={() => setAgain((n) => n + 1)} disabled={loading}>
              Read again
            </button>
          </Notice>
        )}
        {!loading && !loadErr && pays && conn && (
          <div data-testid="not-on-payroll">
            <p style={{ margin: "4px 0 0" }}>
              <strong>This wallet isn't on a payroll yet.</strong> Ask your team to add this address:
            </p>
            <div className="copy-row">
              <span className="mono">{conn.address}</span>
              <CopyButton text={conn.address} label="Copy address" />
            </div>
            <p className="muted small">If you're paid to another account, switch to it.</p>
            <SwitchAccountsHelp />
          </div>
        )}
      </section>
    );

  const many = pays.length > 1;
  return (
    <div className="stack">
      {/* A read that failed after a Collect left the old figures on screen, "ready" and all, with Collect on (Preprod bot run 19, 12-12). */}
      {loadErr && (
        <div data-testid="pay-stale">
          <Notice tone="error">
            {loadErr} The figures below are from before that, so Collect is off until they're read again.{" "}
            <button type="button" className="btn btn-small" onClick={() => setAgain((n) => n + 1)} disabled={loading}>
              Read again
            </button>
          </Notice>
        </div>
      )}
      {many && (
        <p className="muted small pay-count" data-testid="pay-count">
          You're on {pays.length} payrolls. Collect from each one.
        </p>
      )}
      {pays.map((pay, i) => (
        // Keyed by payroll, not by place on its list: a removal shifts the place, and the card (with its "Paid." line) must stay.
        <PayCard key={`${pay.payrollId}#${pays.slice(0, i).filter((x) => x.payrollId === pay.payrollId).length}`} pay={pay} many={many} conn={conn} lovelace={lovelace} loading={loading} stale={loadErr !== null} />
      ))}
    </div>
  );
}

/** One payroll's pay: what's ready, the tiles, the cost line, and its own Collect. */
function PayCard({ pay, many, conn, lovelace, loading, stale }: { pay: MyPay; many: boolean; conn: Connected | null; lovelace: bigint | null; loading: boolean; stale: boolean }) {
  const { blocked, label, run, result } = useAction("Paid. The money is in your wallet, and the payment is in Payment history.");
  return (
    <section className="card pay-card" data-testid="pay-card" data-payroll={pay.payrollName}>
      <div className="card-head">
        <h2>{many ? pay.payrollName : "My pay"}</h2>
        {pay.nextPayday && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() =>
              download(
                many ? `payday-my-paydays-${pay.payrollName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.ics` : "payday-my-paydays.ics",
                memberPaydays({ nextPayday: pay.nextPayday!, periodMs: pay.periodMs, end: pay.end, amountText: money(pay.amount, pay.token), payrollName: pay.payrollName, appUrl: `${location.origin}${location.pathname}#pay` }),
                "text/calendar",
              )
            }
          >
            Add paydays to my calendar
          </button>
        )}
      </div>
      <p className="muted">
        {many ? "" : `From ${pay.payrollName} · `}
        {money(pay.amount, pay.token)} {cadence(pay.nextPayday ?? Date.now(), pay.periodMs)}
        {dollarTag(pay.token) && <span data-testid="pay-token"> · paid in {dollarTag(pay.token)}</span>}
      </p>
      <div className="ready">
        <span>Ready to collect</span>
        <strong>{money(pay.ready, pay.token)}</strong>
      </div>
      <div className="tiles tiles-3">
        <Tile testId="tile-earned" label="Earned so far" value={money(pay.earned, pay.token)} />
        <Tile testId="tile-paid-me" label="Already paid to you" value={money(pay.paid, pay.token)} />
        <Tile testId="tile-next-me" label="Next payday" value={pay.nextPayday ? dayLabel(pay.nextPayday) : "None"} sub={pay.nextPayday ? `${money(pay.amount, pay.token)} more` : "Pay stopped"} />
      </div>
      <p className="muted small" data-testid="ahead" style={{ margin: "8px 0 0" }}>
        {pay.aheadOfYou === 0
          ? "No one is paid ahead of you on this payroll."
          : `${pay.aheadOfYou} ${pay.aheadOfYou === 1 ? "person is" : "people are"} paid ahead of you on this payroll: if its balance runs short, they collect first.`}
      </p>
      {pay.waitingForFunds && (
        <Notice tone="warn">Part of your pay is waiting for your team to add funds. You can collect what's ready now, and the rest once they do.</Notice>
      )}
      {pay.ready > 0n && !demoMode && lowAdaText(lovelace, pay.feeAda) && <Notice tone="warn">{lowAdaText(lovelace, pay.feeAda)}</Notice>}
      {pay.ready > 0n && (
        <p className="muted small" style={{ marginTop: 12 }}>
          {claimCostText({ ready: money(pay.ready, pay.token), fee: money(pay.fee, pay.token), feeBps: pay.feeBps, feeUnits: pay.fee, feeAda: pay.feeAda })}
        </p>
      )}
      <button
        className="btn btn-primary btn-wide"
        disabled={blocked || loading || stale || pay.ready === 0n}
        onClick={() =>
          run(async () => {
            if (!conn) throw new Error("Connect your wallet first.");
            return payday.claim(conn.wallet, pay.payrollId, pay.index);
          })
        }
      >
        {label(many ? `Collect from ${pay.payrollName}` : "Collect my pay")}
      </button>
      {result}
    </section>
  );
}
