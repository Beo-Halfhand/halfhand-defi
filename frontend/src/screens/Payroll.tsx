// "Payroll": set up a payroll, add people, fund it. The team's screen.
import { useEffect, useState } from "react";

import type { Connected } from "../App";
import { isPreprodAddress } from "../lib/format";
import { displayName, rememberName, shortAddress } from "../lib/people";
import { demoMode, payday, type Payroll, type Person } from "../lib/payday";
import { ADDED_LATER_NOTE, earliestStart, earnedSoFar, MAX_BACK_DAYS, setupStartError, totalEarnedSoFar, type NewPerson } from "../lib/backpay";
import { faucetStatus, getTestDollars } from "../lib/faucet";
import { actionToken, defaultPayrollId, fundBlocked, keyOf, NOT_MINE_LABEL } from "../lib/payrolls";
import { cadence, dateShort, dayStart, FREQUENCIES, nextPayday, periodMs, today, type Frequency } from "../lib/schedule";
import { money, parseMoney, TOKENS, tokenById, type Token } from "../lib/tokens";
import { plainError } from "../lib/errors";
import { refreshAll, useSync } from "../lib/sync";
import { Choice, Details, Field, Notice, useAction, VerifyLink } from "../ui";

const needWallet = "Connect your wallet first.";

// ---- people listed at setup (back pay allowed) ----

type Row = { key: number; name: string; address: string; amount: string; freq: Frequency; start: string };
let rowKey = 0;
const newRow = (): Row => ({ key: ++rowKey, name: "", address: "", amount: "", freq: "weekly", start: today() });

function rowErrors(r: Row, token: Token, rows: Row[]) {
  const address = r.address.trim();
  return {
    name: r.name.trim() ? null : "Who are you paying?",
    address: !isPreprodAddress(address)
      ? "Paste their wallet address. Ask them for it; it starts with addr_test1."
      : rows.some((o) => o.key !== r.key && o.address.trim() === address && o.key < r.key)
        ? "This wallet is already on the list."
        : null,
    amount: parseMoney(r.amount, token) ? null : token.dollars ? "Enter an amount, like 500 or 62.50." : "Enter an amount in ADA, like 250.",
    start: setupStartError(r.start),
  };
}

const rowValid = (r: Row, token: Token, rows: Row[]) => Object.values(rowErrors(r, token, rows)).every((x) => !x);

const toPerson = (r: Row, token: Token): NewPerson => ({
  name: r.name.trim(),
  address: r.address.trim(),
  amount: parseMoney(r.amount, token)!,
  periodMs: periodMs(r.freq),
  start: dayStart(r.start),
});

function NewPersonRow({ row, rows, token, touched, onChange, onRemove }: { row: Row; rows: Row[]; token: Token; touched: boolean; onChange: (r: Row) => void; onRemove: () => void }) {
  const errors = rowErrors(row, token, rows);
  const set = (patch: Partial<Row>) => onChange({ ...row, ...patch });
  const value = parseMoney(row.amount, token);
  const startMs = row.start ? dayStart(row.start) : NaN;
  const ok = value !== null && !errors.start && Number.isFinite(startMs);
  const who = row.name.trim() || "This person";
  const first = startMs + periodMs(row.freq);
  return (
    <div className="person-row">
      <div className="row row-2">
        <Field label="Name" error={touched ? errors.name : null}>
          <input value={row.name} onChange={(e) => set({ name: e.target.value })} placeholder="Mary Okafor" maxLength={60} autoComplete="off" />
        </Field>
        <Field label="Their wallet address" error={touched ? errors.address : null}>
          <input value={row.address} onChange={(e) => set({ address: e.target.value })} placeholder="addr_test1…" spellCheck={false} autoComplete="off" />
        </Field>
      </div>
      <div className="row row-2">
        <Field label="Amount each payday" error={touched ? errors.amount : null}>
          <div className="money-input">
            {token.dollars && <span aria-hidden>$</span>}
            <input inputMode="decimal" value={row.amount} onChange={(e) => set({ amount: e.target.value })} placeholder={token.dollars ? "500.00" : "250"} />
            {!token.dollars && <span aria-hidden>ADA</span>}
          </div>
        </Field>
        <Field label="Started (or starts)" hint={`Up to ${MAX_BACK_DAYS} days back: pay already earned is ready to claim.`} error={touched ? errors.start : null}>
          <input type="date" value={row.start} min={earliestStart()} onChange={(e) => set({ start: e.target.value })} />
        </Field>
      </div>
      <div className="field">
        <span className="field-label">How often</span>
        <Choice name={`freq-${row.key}`} value={row.freq} options={FREQUENCIES.map((f) => ({ id: f.id, label: f.label }))} onChange={(freq) => set({ freq })} />
      </div>
      {ok && (
        <p className="sentence">
          Pay <strong>{row.name.trim() || "this person"}</strong> <strong>{money(value!, token)}</strong> {cadence(first, periodMs(row.freq))}.{" "}
          {startMs < Date.now() ? (
            <>
              {who} has earned <strong>{money(earnedSoFar(value!, periodMs(row.freq), startMs), token)}</strong> so far.
            </>
          ) : (
            <>First payday {dateShort(first)}.</>
          )}
        </p>
      )}
      <button type="button" className="btn btn-ghost btn-small" onClick={onRemove}>
        Remove {row.name.trim() ? row.name.trim().split(" ")[0] : "this person"}
      </button>
    </div>
  );
}

function SetUp({ conn, token, setToken, onCreated }: { conn: Connected | null; token: Token; setToken: (t: Token) => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  // Prefilled with you: you sign the setup, so you're an approver.
  const [approvers, setApprovers] = useState(conn?.address ?? "");
  useEffect(() => {
    if (conn) setApprovers((a) => (a.trim() ? a : conn.address));
  }, [conn?.address]);
  const [needed, setNeeded] = useState("1");
  const [touched, setTouched] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const { blocked, label, run, result } = useAction("Payroll created.");
  let meKey: string | null = null;
  try {
    meKey = conn ? keyOf(conn.address) : null;
  } catch {
    meKey = null;
  }

  const list = approvers.split(/[\s,]+/).filter(Boolean);
  const bad = list.find((a) => !isPreprodAddress(a));
  const n = Number(needed);
  const max = Math.max(list.length, 1);
  const errors = {
    name: name.trim() ? null : "Give your payroll a name, like your team or company.",
    approvers: list.length === 0 ? "Add at least one person who approves changes (you can add yourself)." : bad ? "One of these isn't a wallet address on the test network. They start with addr_test1." : null,
    needed: Number.isInteger(n) && n >= 1 && n <= max ? null : `Pick a number from 1 to ${max}.`,
  };
  const peopleOk = rows.every((r) => rowValid(r, token, rows));
  const valid = !errors.name && !errors.approvers && !errors.needed && peopleOk;
  const people = peopleOk ? rows.map((r) => toPerson(r, token)) : [];
  const owedNow = totalEarnedSoFar(people);

  return (
    <section className="card">
      <h2>Set up payroll</h2>
      <p className="muted">One-time setup. Your team's money sits in the payroll account until people claim their pay.</p>
      {!conn && <Notice tone="info">Your wallet is your sign-in. Connect it above to set up payroll: you'll be the first approver.</Notice>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            const hash = await payday.createPayroll(conn.wallet, { name: name.trim(), token, approvers: list, approvalsNeeded: n, people });
            setRows([]);
            onCreated();
            return hash;
          });
        }}
      >
        <Field label="Payroll name" error={touched ? errors.name : null}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Studio payroll" maxLength={40} />
        </Field>
        <div className="field">
          <span className="field-label">Pay people in</span>
          <Choice
            name="token"
            value={token.id}
            options={TOKENS.map((t) => ({ id: t.id, label: t.label, hint: t.blurb }))}
            onChange={(id) => setToken(tokenById(id))}
          />
        </div>
        <Field label="Who approves changes" hint="Wallet addresses, one per line. You're filled in; add anyone else who should OK adding or removing people and moving money out." error={touched ? errors.approvers : null}>
          <textarea rows={3} value={approvers} onChange={(e) => setApprovers(e.target.value)} placeholder="addr_test1…" spellCheck={false} />
        </Field>
        {list.length > 0 && (
          <ul className="approver-list small mono" data-testid="approver-preview">
            {list.map((a, i) => {
              let mine = false;
              try {
                mine = meKey !== null && keyOf(a) === meKey;
              } catch {
                mine = false;
              }
              return (
                <li key={a + i}>
                  {shortAddress(a)}
                  {mine ? " (you)" : ""}
                </li>
              );
            })}
          </ul>
        )}
        {conn && !list.includes(conn.address) && (
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setApprovers((a) => (a.trim() ? a.trim() + "\n" : "") + conn.address)}>
            + Add me
          </button>
        )}
        <Field label={`Approvals needed (of ${list.length || 1})`} hint="How many of them must OK a change." error={touched ? errors.needed : null}>
          <input className="input-short" inputMode="numeric" value={needed} onChange={(e) => setNeeded(e.target.value)} />
        </Field>
        <div className="field">
          <span className="field-label">People to pay</span>
          <p className="muted">
            Optional. People listed now can start up to {MAX_BACK_DAYS} days back, so pay they've already earned is ready to claim. {ADDED_LATER_NOTE}
          </p>
          {rows.map((r) => (
            <NewPersonRow
              key={r.key}
              row={r}
              rows={rows}
              token={token}
              touched={touched}
              onChange={(next) => setRows((rs) => rs.map((x) => (x.key === r.key ? next : x)))}
              onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
            />
          ))}
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setRows((rs) => [...rs, newRow()])}>
            + Add a person
          </button>
        </div>
        {people.length > 0 && (
          <p className="sentence">
            Earned so far, everyone: <strong>{money(owedNow, token)}</strong>.{" "}
            {owedNow > 0n ? "After you create the payroll, fund at least this much, plus Payday's fee, so it can be claimed right away." : "Nothing is owed yet."}
          </p>
        )}
        <button className="btn btn-primary" disabled={blocked}>{label("Create payroll")}</button>
      </form>
      {result}
    </section>
  );
}

function PersonRow({ p, payroll, conn, onChange }: { p: Person; payroll: Payroll; conn: Connected | null; onChange: () => void }) {
  const { blocked, label, run, result } = useAction(p.end === undefined ? "Pay stopped." : "Removed.");
  const next = nextPayday(p.start, p.periodMs, Date.now(), p.end);
  const stopped = p.end !== undefined;
  const removable = stopped && p.end! <= Date.now() - 30_000 && p.owed === 0n;
  const act = (fn: (w: Connected["wallet"]) => Promise<string>) =>
    run(async () => {
      if (!conn) throw new Error(needWallet);
      const hash = await fn(conn.wallet);
      onChange();
      return hash;
    });
  return (
    <li>
      <div className="person-main">
        <strong>{displayName(p.address, p.name)}</strong>
        <span>
          {money(p.amount, payroll.token)} {cadence(p.start, p.periodMs)}
        </span>
      </div>
      <div className="person-sub muted small">
        {next ? `Next payday ${dateShort(next)}` : `Pay stopped ${dateShort(p.end!)}`} · {money(p.paid, payroll.token)} paid so far
        {p.owed > 0n && ` · ${money(p.owed, payroll.token)} waiting to be claimed`}
      </div>
      <div className="person-actions">
        {!stopped && (
          <button className="btn btn-ghost btn-small" disabled={blocked} onClick={() => act((w) => payday.stopPay(w, payroll.id, p.index, payroll.approvalsNeeded))}>
            {label("Stop pay")}
          </button>
        )}
        {removable && (
          <button className="btn btn-ghost btn-small" disabled={blocked} onClick={() => act((w) => payday.removePerson(w, payroll.id, p.index, payroll.approvalsNeeded))}>
            {label("Remove from payroll")}
          </button>
        )}
        {stopped && !removable && <span className="muted small">They keep what they earned. Remove them once it's all claimed.</span>}
      </div>
      <Details rows={[["Wallet", p.address]]} />
      {result}
    </li>
  );
}

function People({ payroll, conn, onChange }: { payroll: Payroll; conn: Connected | null; onChange: () => void }) {
  if (payroll.people.length === 0) return <p className="muted">No one on payroll yet. Add your first person below.</p>;
  return (
    <ul className="people">
      {payroll.people.map((p) => (
        <PersonRow key={p.address + p.index} p={p} payroll={payroll} conn={conn} onChange={onChange} />
      ))}
    </ul>
  );
}

function AddPerson({ conn, token, payroll, onChange }: { conn: Connected | null; token: Token; payroll: Payroll | null; onChange: () => void }) {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [freq, setFreq] = useState<Frequency>("weekly");
  const [start, setStart] = useState(today);
  const [touched, setTouched] = useState(false);
  const { blocked, label, run, result } = useAction("Added.");

  const value = parseMoney(amount, token);
  const startMs = start ? dayStart(start) : NaN;
  const errors = {
    name: name.trim() ? null : "Who are you paying?",
    address: isPreprodAddress(address) ? null : "Paste their wallet address. Ask them for it; it starts with addr_test1.",
    amount: value ? null : token.dollars ? "Enter an amount, like 500 or 62.50." : "Enter an amount in ADA, like 250.",
    start: start && start >= today() ? null : "Pick today or a later date.",
  };
  const valid = Object.values(errors).every((x) => !x);
  const first = Number.isFinite(startMs) ? startMs + periodMs(freq) : NaN;
  const who = name.trim() || "this person";

  return (
    <section className="card">
      <h2>Add a person</h2>
      <p className="muted">They get paid on schedule and claim it from their own wallet, whenever they like.</p>
      <p className="muted">{ADDED_LATER_NOTE}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            if (!payroll) throw new Error("Set up your payroll first.");
            rememberName(address.trim(), name);
            const hash = await payday.addPerson(conn.wallet, payroll.id, { address: address.trim(), amount: value!, periodMs: periodMs(freq), start: startMs, approvalsNeeded: payroll.approvalsNeeded });
            onChange();
            return hash;
          });
        }}
      >
        <Field label="Name" error={touched ? errors.name : null}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Mary Okafor" maxLength={60} autoComplete="off" />
        </Field>
        <Field label="Their wallet address" error={touched ? errors.address : null}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="addr_test1…" spellCheck={false} autoComplete="off" />
        </Field>
        <div className="row row-2">
          <Field label="Amount each payday" error={touched ? errors.amount : null}>
            <div className="money-input">
              {token.dollars && <span aria-hidden>$</span>}
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={token.dollars ? "500.00" : "250"} />
              {!token.dollars && <span aria-hidden>ADA</span>}
            </div>
          </Field>
          <Field label="Starts" error={touched ? errors.start : null}>
            <input type="date" value={start} min={today()} onChange={(e) => setStart(e.target.value)} />
          </Field>
        </div>
        <div className="field">
          <span className="field-label">How often</span>
          <Choice name="freq" value={freq} options={FREQUENCIES.map((f) => ({ id: f.id, label: f.label }))} onChange={setFreq} />
        </div>
        {value !== null && Number.isFinite(first) && (
          <p className="sentence">
            Pay <strong>{who}</strong> <strong>{money(value, token)}</strong> {cadence(first, periodMs(freq))}. First payday {dateShort(first)}.
          </p>
        )}
        <button className="btn btn-primary" disabled={blocked}>{label(`Add ${name.trim() ? name.trim().split(" ")[0] : "person"}`)}</button>
      </form>
      {result}
    </section>
  );
}

function Fund({ conn, payroll, token, onChange }: { conn: Connected | null; payroll: Payroll | null; token: Token; onChange: () => void }) {
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => setConfirmed(false), [payroll?.id]);
  const { blocked: sending, label, run, result } = useAction("Payroll funded.");
  const value = parseMoney(amount, token);
  const err = value ? null : "Enter an amount, like 1000.";
  const blocked = payroll ? fundBlocked(payroll, confirmed) : null;

  const owedNow = payroll ? payroll.people.reduce((s, p) => s + p.owed, 0n) : 0n;

  // Rough runway: balance divided by what the payroll pays per week.
  let runway: string | null = null;
  if (payroll && payroll.people.length > 0) {
    const perWeek = payroll.people.reduce((s, p) => s + (p.amount * 604_800_000n) / BigInt(p.periodMs), 0n);
    if (perWeek > 0n) {
      const weeks = Number(payroll.balance / perWeek);
      runway = weeks < 1 ? "Less than a week of pay left. Add funds soon." : `Enough for about ${weeks} week${weeks === 1 ? "" : "s"} of pay.`;
    }
  }

  return (
    <section className="card">
      <h2>Fund payroll</h2>
      {payroll ? (
        <>
          <p>
            Balance <strong>{money(payroll.balance, payroll.token)}</strong>. <span className="muted">{runway}</span>
          </p>
          {owedNow > 0n && (
            <p className="sentence">
              Earned so far and not yet claimed: <strong>{money(owedNow, payroll.token)}</strong>.
              {payroll.balance < owedNow && <> Add at least {money(owedNow - payroll.balance, payroll.token)} more, plus Payday's fee, so it can all be claimed now.</>}
            </p>
          )}
        </>
      ) : (
        <p className="muted">Add money so people can claim their pay.</p>
      )}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (err || blocked) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            if (!payroll) throw new Error("Set up your payroll first.");
            const hash = await payday.fund(conn.wallet, payroll, value!, confirmed);
            onChange();
            return hash;
          });
        }}
      >
        <Field label="Amount" error={touched ? err : null}>
          <div className="money-input">
            {token.dollars && <span aria-hidden>$</span>}
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1,000" />
            {!token.dollars && <span aria-hidden>ADA</span>}
          </div>
        </Field>
        <button className="btn btn-primary" disabled={sending}>{label("Add funds")}</button>
      </form>
      {payroll && !payroll.mine && (
        <label className="confirm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{" "}
          I didn't create this payroll. I know all {payroll.approverAddresses.length} approvers listed above and want to add my money to it.
        </label>
      )}
      {touched && blocked && <Notice tone="warn">{blocked}</Notice>}
      {result}
    </section>
  );
}

/** Who approves changes: every approver's address, with "you" marked. */
function Approvers({ payroll, conn }: { payroll: Payroll; conn: Connected | null }) {
  let me: string | null = null;
  try {
    me = conn ? keyOf(conn.address) : null;
  } catch {
    me = null;
  }
  return (
    <div className="approvers">
      <p className="muted small">
        {payroll.approvalsNeeded} of {payroll.approvers.length} approve changes, including moving money out. Approvers:
      </p>
      <ul className="small mono">
        {payroll.approvers.map((k, i) => (
          <li key={k}>
            {/* Yours: the address you're connected with (the contract keeps only its key). */}
            {k === me && conn ? conn.address : payroll.approverAddresses[i]}
            {k === me ? " (you)" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Switch between payrolls; ones you didn't create are labelled. */
function Switcher({ list, openId, onOpen }: { list: Payroll[]; openId: string | null; onOpen: (id: string) => void }) {
  if (list.length <= 1 && list.every((p) => p.mine)) return null;
  return (
    <section className="card">
      <h2>Your payrolls</h2>
      <ul className="people">
        {list.map((p) => (
          <li key={p.id}>
            <div className="person-main">
              <strong>{p.mine ? p.name : NOT_MINE_LABEL}</strong>
              <span className="muted small">{p.approvalsNeeded} of {p.approvers.length} approve · {money(p.balance, p.token)}</span>
            </div>
            <div className="person-actions">
              {p.id === openId ? (
                <span className="muted small">Showing</span>
              ) : (
                <button type="button" className="btn btn-ghost btn-small" onClick={() => onOpen(p.id)}>Open</button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The preprod demo's "Get 1,000 test dollars", shown only when this server's faucet is on. */
function TestDollars({ conn, onGot }: { conn: Connected | null; onGot: () => void }) {
  const [dollars, setDollars] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  useEffect(() => {
    if (!demoMode) faucetStatus().then((s) => setDollars(s.enabled ? s.dollars : 0));
  }, []);
  if (!dollars || !conn) return null;
  const label = `Get ${dollars.toLocaleString("en-US")} test dollars`;
  return (
    <section className="card">
      <h2>Test dollars</h2>
      <p className="muted">
        This demo runs on Cardano's test network and pays in pdUSD, a test dollar with no value. Get {dollars.toLocaleString("en-US")} for this wallet to fund a payroll, once a day.
      </p>
      <button
        type="button"
        className="btn btn-ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          setTx(null);
          try {
            setTx(await getTestDollars(conn.address));
            onGot();
            refreshAll(); // the header balance too
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Sending… (about a minute)" : label}
      </button>
      {error && <Notice tone="error">{error}</Notice>}
      {tx && (
        <Notice tone="ok">
          Sent {dollars.toLocaleString("en-US")} test dollars to this wallet. Your wallet may take a minute to show them. <VerifyLink txHash={tx} label="Verify on chain" />
        </Notice>
      )}
    </section>
  );
}

export default function PayrollScreen({ conn }: { conn: Connected | null }) {
  const [list, setList] = useState<Payroll[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [token, setToken] = useState<Token>(TOKENS[0]);
  const payroll = list.find((p) => p.id === openId) ?? null;

  const [loadErr, setLoadErr] = useState<string | null>(null);
  const reload = () => {
    setLoadErr(null);
    payday
      .myPayrolls(conn?.wallet ?? null)
      .then((l) => {
        setList(l);
        // Keep what's open; else the newest payroll this browser created. Never someone else's by default.
        setOpenId((prev) => (prev && l.some((p) => p.id === prev) ? prev : defaultPayrollId(l)));
      })
      .catch((e) => setLoadErr(plainError(e)));
  };
  const { version } = useSync();
  useEffect(reload, [conn, version]);
  useEffect(() => {
    if (payroll) setToken(payroll.token);
  }, [payroll?.id]);

  return (
    <div className="stack">
      {loadErr && <Notice tone="error">{loadErr}</Notice>}
      <Switcher list={list} openId={openId} onOpen={setOpenId} />
      {!list.some((p) => p.mine) && <SetUp conn={conn} token={token} setToken={setToken} onCreated={reload} />}
      {payroll && (
        <section className="card">
          <div className="card-head">
            <h2>{payroll.name}</h2>
            <span className="muted small">{payroll.approvalsNeeded} of {payroll.approvers.length} approve changes</span>
          </div>
          {!payroll.mine && (
            <Notice tone="warn">
              {NOT_MINE_LABEL}. You didn't create this payroll in this browser. Its approvers below can move money out of it, so only add funds if you know every one of them.
            </Notice>
          )}
          <Approvers payroll={payroll} conn={conn} />
          <People payroll={payroll} conn={conn} onChange={reload} />
        </section>
      )}
      <AddPerson conn={conn} token={actionToken(payroll, token)} payroll={payroll} onChange={reload} />
      <Fund conn={conn} payroll={payroll} token={actionToken(payroll, token)} onChange={reload} />
      <TestDollars conn={conn} onGot={reload} />
    </div>
  );
}
