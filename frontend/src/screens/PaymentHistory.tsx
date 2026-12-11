// "Payment history": every funding, every pay collected and every change, read
// from public chain data, each with its own receipt. Filter by team member and
// type; export CSV (a spreadsheet or an accountant) or JSON.
import { useEffect, useMemo, useRef, useState } from "react";

import type { Connected } from "../App";
import { plainError } from "../lib/errors";
import { download } from "../lib/ics";
import { payday } from "../lib/payday";
import { publicWallet } from "../lib/people";
import type { ReadProblem } from "../lib/activity";
import { exportName, KIND_LABEL, PERIODS, periodRange, readSince, toCsv, toJson, yearToDate, type Activity, type ActivityKind, type Period } from "../lib/records";
import { newestOnly, useSync } from "../lib/sync";
import { money } from "../lib/tokens";
import { Chip, Notice, VerifyLink, type ChipTone } from "../ui";

const KIND_TONE: Record<ActivityKind, ChipTone> = { funding: "green", collected: "blue", change: "grey" };
const date = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Why the list may be short, in plain words, and what to do. */
const SHORT_BECAUSE: Record<ReadProblem, string> = {
  quota:
    "The chain data provider's daily request limit is used up, so this list is missing some transactions. It shows what was read, and exports hold only that. Try again tomorrow: the limit resets at midnight UTC.",
  rate: "The chain data provider is limiting requests right now, so this list is missing some transactions. It shows what was read, and exports hold only that. Wait a minute, then press Refresh.",
  failed: "The chain data provider kept failing, so this list may be missing transactions. It shows what was read, and exports hold only that. Press Refresh to try again.",
  missing: "Some of the newest transactions can't be read yet (the provider can be a block behind), so they aren't shown. Press Refresh in a minute.",
  cap: "A payroll here has more than 5,000 transactions: this list and its exports hold only the newest 5,000. Older ones are on chain.",
};

export default function History({ conn }: { conn: Connected | null }) {
  const [items, setItems] = useState<Activity[] | null>(null);
  const [scope, setScope] = useState<"team" | "mine" | "none">("team");
  const [complete, setComplete] = useState(true);
  const [problem, setProblem] = useState<ReadProblem | null>(null);
  const [loading, setLoading] = useState(false);
  const [period, setPeriod] = useState<Period>("all");
  const [err, setErr] = useState<string | null>(null);
  const [member, setMember] = useState("all");
  const [kind, setKind] = useState<"all" | ActivityKind>("all");

  // A period other than all time reads only back to its start (and this year, for the year's totals).
  const since = readSince(period, new Date());
  // Only the newest read sets the screen: one started before a Refresh, a wallet change or a new period is dropped.
  const reads = useRef(newestOnly());
  // What's shown stays (and its filters work) while a new read runs; another wallet starts empty.
  const load = () => {
    const newest = reads.current.start();
    setErr(null);
    setLoading(true);
    payday
      .history(conn?.wallet ?? null, { since })
      .then((h) => {
        if (!newest()) return;
        setItems(h.items);
        setScope(h.scope);
        setComplete(h.complete);
        setProblem(h.problem);
      })
      .catch((e) => {
        if (!newest()) return;
        setErr(plainError(e));
        setItems([]);
      })
      .finally(() => {
        if (newest()) setLoading(false);
      });
  };
  const { version } = useSync();
  useEffect(() => setItems(null), [conn]);
  useEffect(load, [version, conn, since]);
  useEffect(() => () => reads.current.stop(), []);

  const members = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of items ?? []) if (a.member) m.set(a.member, a.memberName ?? publicWallet(a.member));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [items]);
  const [from, to] = periodRange(period, new Date());
  const shown = (items ?? []).filter((a) => (member === "all" || a.member === member) && (kind === "all" || a.kind === kind) && a.time >= from && a.time < to);
  const ytd = yearToDate(items ?? []);
  // Local time, naming the period (payday-history-2026-11.csv), like the filters.
  const name = exportName(period, new Date());

  return (
    <section className="card">
      <div className="card-head">
        <h2>Payment history</h2>
        <div className="head-actions">
          <button className="btn btn-small" disabled={!shown.length} onClick={() => download(`${name}.csv`, toCsv(shown), "text/csv")}>Export CSV</button>
          <button className="btn btn-small" disabled={!shown.length} onClick={() => download(`${name}.json`, toJson(shown), "application/json")}>Export JSON</button>
          <button className="btn btn-small btn-ghost" disabled={loading} onClick={load}>{loading ? "Reading…" : "Refresh"}</button>
        </div>
      </div>
      <p className="muted small">
        {scope === "mine"
          ? "Your own pay: every payment you collected, with its public receipt."
          : "Every payment is public on chain, with its own receipt anyone can check. Exports hold what the filters show, dated in your local time."}
      </p>

      {ytd.length > 0 && (
        <div className="ytd" aria-label="Collected this year">
          {ytd.map((y) => (
            <div key={y.member + y.token.unit}>
              <span>{y.name ?? publicWallet(y.member)}, this year</span>
              <strong>{money(y.total, y.token)}</strong>
            </div>
          ))}
        </div>
      )}

      {(items?.length ?? 0) > 0 && (
        <div className="filters">
          <label>
            Team member
            <select value={member} onChange={(e) => setMember(e.target.value)}>
              <option value="all">Everyone</option>
              {members.map(([a, n]) => <option key={a} value={a}>{n}</option>)}
            </select>
          </label>
          <label>
            When
            <select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label>
            Type
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="all">All types</option>
              <option value="funding">Funding</option>
              <option value="collected">Pay collected</option>
              <option value="change">Changes</option>
            </select>
          </label>
        </div>
      )}

      {err && <Notice tone="error">{err}</Notice>}
      {items && !complete && !loading && <Notice tone="warn">{SHORT_BECAUSE[problem ?? "failed"]}</Notice>}
      {(items === null || (loading && shown.length === 0)) && <p className="muted">Loading…</p>}
      {items?.length === 0 && !err && !loading && complete && scope === "none" && (
        <div className="empty">
          <strong>No payments yet.</strong>
          Connect your wallet to see your team's payments, or your own pay if you're a team member.
        </div>
      )}
      {items?.length === 0 && !err && !loading && complete && scope !== "none" && (
        <div className="empty">
          <strong>No payments yet.</strong>
          When your team adds funds or someone collects pay, it shows here with its own public receipt.
        </div>
      )}
      {items && items.length > 0 && shown.length === 0 && !loading && <p className="muted">Nothing matches these filters.</p>}
      {shown.length > 0 && (
        <table className="data">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Team member</th>
              <th>What</th>
              <th className="num">Amount</th>
              <th className="num">Fee</th>
              <th>Status</th>
              <th><span className="sr-only">Receipt</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a, i) => (
              <tr key={(a.txHash || "ex") + i}>
                <td className="cell-main nowrap"><strong>{date(a.time)}</strong></td>
                <td data-label="Type"><Chip tone={KIND_TONE[a.kind]}>{KIND_LABEL[a.kind]}</Chip></td>
                <td data-label="Team member">{a.member ? (a.memberName ?? <span className="mono">{publicWallet(a.member)}</span>) : <span className="muted">—</span>}</td>
                <td data-label="What">{a.label}</td>
                <td className="num" data-label="Amount">{a.amount > 0n ? money(a.amount, a.token) : "—"}</td>
                <td className="num" data-label="Fee">{a.fee > 0n ? money(a.fee, a.token) : "—"}</td>
                <td data-label="Status"><Chip tone="green">Recorded</Chip></td>
                <td className="actions-cell">{a.txHash ? <VerifyLink txHash={a.txHash} label="Receipt" /> : <span className="muted small">Example</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
