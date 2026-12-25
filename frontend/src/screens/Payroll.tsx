// "Payroll": the team's home. How PayDay works, the first-run checklist, then
// for an open payroll: what's due next and whether the balance covers it,
// four numbers, the next paydays, the team members, and the two actions
// (add a team member, add funds). Without a payroll: set one up.
import { useEffect, useRef, useState } from "react";

import type { Connected } from "../App";
import { DateField } from "../DateField";
import { addDays, ADDED_LATER_NOTE, earliestStart, earnedSoFar, localDate, MAX_BACK_DAYS, totalEarnedSoFar, type NewPerson } from "../lib/backpay";
import { isMainnetAddress, isPreprodAddress, MAINNET_ADDRESS_TEXT } from "../lib/format";
import { MAX_NAME, newRow, rowErrors, rowValid, toPerson, withAmount, type Row } from "../lib/setupRows";
import { download, topUpReminders } from "../lib/ics";
import { faucetStatus, getTestDollars } from "../lib/faucet";
import { demoMode, payday, type Payroll, type Person } from "../lib/payday";
import { displayName, rememberName, shortAddress } from "../lib/people";
import { balanceLine, checklist, planPeople, coversDays, fundingPicks, needAt, needToCollectAt, owedWithFee, paydaysOf, todos, upcoming, type PlanPerson, type Todo } from "../lib/plan";
import { fundBlocked, keyOf, NOT_MINE_LABEL } from "../lib/payrolls";
import { cadence, dayLabel, dayStart, FREQUENCIES, nextPayday, periodMs, today, type Frequency } from "../lib/schedule";
import { takeOutOn } from "../lib/takeOut";
import { ImportPeople, PendingImport, useImport } from "./ImportPeople";
import { TakeOut } from "./TakeOut";
import { currencyOf } from "../PayrollBar";
import { refreshAll } from "../lib/sync";
import { coinName, dollarTag, money, moneyUp, parseMoney, plainUnitsUp, TOKENS, tokenById, type Token } from "../lib/tokens";
import { MAX_FEE_BPS } from "payday-off-chain";
import { Avatar, Chip, Choice, CopyButton, Field, Notice, Tile, UpdatedLine, useAction, VerifyLink } from "../ui";

const needWallet = "Connect your wallet first.";
const USDM = TOKENS.find((t) => t.id === "usdm");
const DAY = 86_400_000;
const monthDay = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const appUrl = () => `${location.origin}${location.pathname}`;

/** Only Monthly needs saying: weekly and every two weeks are exact (hand test 12-11: it showed under Weekly). */
const MonthlyHint = ({ freq }: { freq: Frequency }) => (freq === "monthly" ? <span className="field-hint" data-testid="monthly-hint">Monthly pays every 30 days.</span> : null);

function goTo(id: string) {
  const el = document.getElementById(id);
  el?.scrollIntoView({ behavior: "smooth", block: "start" });
  el?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
}

// ---- How PayDay works (open on the first visit, folded after) ----

const HOW_SEEN = "payday.howSeen";
function HowItWorks() {
  const [open] = useState(() => {
    try {
      return localStorage.getItem(HOW_SEEN) === null;
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(HOW_SEEN, "1");
    } catch {
      /* private mode: always open, that's fine */
    }
  }, []);
  return (
    <details className="card how" open={open}>
      <summary>How PayDay works</summary>
      <p className="how-lead">
        PayDay runs payroll for small teams, in digital dollars. You add funds to your payroll balance; on payday each team member collects their own pay into
        their wallet.
      </p>
      <ol>
        <li><strong>Your wallet is your sign-in.</strong> No email or password: your wallet (we've tested Lace and 1AM) asks you before anything is sent.</li>
        <li><strong>The money stays in your payroll balance, not with PayDay.</strong> It sits on Cardano, and only your approvers can add or stop people and move unearned money out.</li>
        <li><strong>Team members collect their own pay</strong> from their wallet, any time after payday. They can only collect pay they've earned.</li>
        <li><strong>What it costs: PayDay's fee is 0.5%</strong> of each payment, from the payroll balance. Each action also has a small network fee in tADA, paid by the wallet that signs it.</li>
        <li><strong>Every payment is public on chain,</strong> with its own receipt anyone can check. Export it all for your books from Payment history.</li>
        <li><strong>Mistakes can't be undone on chain,</strong> so PayDay shows you who, how much and where before you sign. Check new wallet addresses with the person.</li>
      </ol>
    </details>
  );
}

// ---- first-run checklist ----

function Checklist({ conn, payroll }: { conn: Connected | null; payroll: Payroll | null }) {
  const steps = checklist({ connected: !!conn || demoMode, hasPayroll: !!payroll?.mine, hasMember: (payroll?.people.length ?? 0) > 0, funded: (payroll?.balance ?? 0n) > 0n });
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  return (
    <section className="card checklist" aria-label="Get started">
      <div className="card-head">
        <h2>Get started</h2>
        <span className="muted small">{done} of {steps.length} done</span>
      </div>
      <div className="checklist-bar" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
        <span style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>
      <ol>
        {steps.map((s) => (
          <li key={s.id} className={s.done ? "done" : ""}>
            <span className="tick" aria-hidden>✓</span>
            {s.label}
            <span className="sr-only">{s.done ? " (done)" : " (to do)"}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---- people listed at setup (back pay allowed) ----

/** The plain line under a start date. */
function startLine(amount: bigint | null, ms: number, startMs: number, token: Token): string {
  if (!Number.isFinite(startMs)) return "";
  const earned = amount ? earnedSoFar(amount, ms, startMs) : 0n;
  if (earned > 0n) return `${money(earned, token)} ready to collect right away. Next payday: ${dayLabel(nextPayday(startMs, ms)!)}.`;
  return `First payday: ${dayLabel(nextPayday(startMs, ms)!)}.`;
}

function NewPersonRow({ row, rows, token, touched, onChange, onRemove }: { row: Row; rows: Row[]; token: Token; touched: boolean; onChange: (r: Row) => void; onRemove: () => void }) {
  const errors = rowErrors(row, token, rows);
  const set = (patch: Partial<Row>) => onChange({ ...row, ...patch });
  const value = parseMoney(row.amount, token);
  const startMs = row.start ? dayStart(row.start) : NaN;
  const ms = periodMs(row.freq);
  // "Last payday": the start one period back, so a full period's pay is ready on day one.
  const lastPayday = addDays(today(), -Math.round(ms / DAY));
  return (
    <div className="person-row">
      <div className="row row-2">
        <Field label="Name" hint="Kept in this browser only, so you see names instead of wallet addresses." error={touched ? errors.name : null}>
          <input value={row.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Alex Rivera" maxLength={MAX_NAME} autoComplete="off" />
        </Field>
        <Field label="Their wallet address" hint="They copy it from their wallet's Receive screen." error={touched ? errors.address : null}>
          <input value={row.address} onChange={(e) => set({ address: e.target.value })} placeholder="addr_test1…" spellCheck={false} autoComplete="off" />
        </Field>
      </div>
      <div className="row row-2">
        <Field label="Pay each payday" hint="What they get each payday. PayDay's fee comes from the balance, not their pay." error={touched ? errors.amount : null}>
          <div className="money-input">
            {token.dollars && <span aria-hidden>$</span>}
            <input inputMode="decimal" value={row.amount} onChange={(e) => onChange(withAmount(row, e.target.value))} placeholder={token.dollars ? "e.g. 1,200" : "e.g. 250"} />
            {!token.dollars && <span aria-hidden>{coinName(token)}</span>}
          </div>
        </Field>
        <Field label="Started (or starts)" hint={touched && errors.start ? undefined : startLine(value, ms, startMs, token) || `Up to ${MAX_BACK_DAYS} days back.`} error={touched ? errors.start : null}>
          <DateField label="Start date" value={row.start} min={earliestStart()} onChange={(start) => set({ start })} quick={[{ label: "Today", value: today() }, { label: "Last payday", value: lastPayday }]} />
        </Field>
      </div>
      <div className="field">
        <span className="field-label">How often</span>
        <Choice name={`freq-${row.key}`} value={row.freq} options={FREQUENCIES.map((f) => ({ id: f.id, label: f.label }))} onChange={(freq) => set({ freq })} />
        <MonthlyHint freq={row.freq} />
      </div>
      <button type="button" className="btn btn-ghost btn-small" onClick={onRemove}>
        Remove {row.name.trim() ? row.name.trim().split(" ")[0] : "this team member"}
      </button>
    </div>
  );
}

/** Who the setup puts on the payroll, listed before signing. */
function WillAdd({ rows, people, peopleOk, waiting, token }: { rows: Row[]; people: NewPerson[]; peopleOk: boolean; waiting: boolean; token: Token }) {
  const freq = (ms: number) => (FREQUENCIES.find((f) => f.ms === ms)?.label ?? "").toLowerCase();
  return (
    <div className="will-add" data-testid="will-add">
      {!peopleOk ? (
        <p className="muted small">Fix the team members above, then this lists who will be added.</p>
      ) : people.length === 0 && waiting ? (
        <p className="muted small">Nobody from the pasted rows is on this list yet: import them first.</p>
      ) : people.length === 0 ? (
        <p className="muted small">No team members will be added now. You can add them once the payroll is set up.</p>
      ) : (
        <>
          <p className="small" style={{ margin: 0 }}>
            <strong>
              {people.length} {people.length === 1 ? "person" : "people"} will be added when you sign:
            </strong>
          </p>
          <ul className="will-add-list small">
            {people.map((p, i) => (
              <li key={rows[i]?.key ?? i}>
                <strong>{p.name}</strong> · <span className="mono">{shortAddress(p.address)}</span> · {money(p.amount, token)}
                {dollarTag(token) ? ` ${dollarTag(token)}` : ""} {freq(p.periodMs)}, from {dayLabel(p.start)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** `onSent`: an unclear one went through after all, or may have: leave this form, so Create can't make a second payroll. */
function SetUp({ conn, onCreated, onCancel, onSent }: { conn: Connected | null; onCreated: (payrollId: string, people: number) => void; onCancel?: () => void; onSent: () => void }) {
  const [name, setName] = useState("");
  // Each new form starts at the default money (the first in TOKENS: tUSDM), never the open payroll's (Demo A, 12-11).
  const [token, setToken] = useState<Token>(TOKENS[0]);
  // Prefilled with you: you sign the setup, so you're an approver.
  const [approvers, setApprovers] = useState(conn?.address ?? "");
  useEffect(() => {
    if (conn) setApprovers((a) => (a.trim() ? a : conn.address));
  }, [conn?.address]);
  const [touched, setTouched] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  // A refused spreadsheet import holds Create until it's fixed or cleared (Demo A, 12-11);
  // so do rows pasted but not imported (hand test 12-12: they were dropped without a word).
  const imp = useImport({ rows, token, onImport: (next) => setRows(next) });
  const importRefused = imp.refused;
  const { blocked, label, run, result } = useAction("Payroll created.", { sent: onSent });
  let meKey: string | null = null;
  try {
    meKey = conn ? keyOf(conn.address) : null;
  } catch {
    meKey = null;
  }

  const list = approvers.split(/[\s,]+/).filter(Boolean);
  const bad = list.find((a) => !isPreprodAddress(a));
  const n = 1; // the app signs with one wallet for now (see the line under Approvers)
  const max = Math.max(list.length, 1);
  const errors = {
    name: name.trim() ? null : "Give your payroll a name, like your team or company.",
    approvers: list.length === 0 ? "Add at least one approver (you can add yourself)." : bad ? (isMainnetAddress(bad) ? MAINNET_ADDRESS_TEXT : "One of these isn't a wallet address on Preprod. They start with addr_test1.") : null,
  };
  const peopleOk = rows.every((r) => rowValid(r, token, rows));
  const valid = !errors.name && !errors.approvers && peopleOk && !importRefused && !imp.waiting;
  const people = peopleOk ? rows.map((r) => toPerson(r, token)) : [];
  const owedNow = totalEarnedSoFar(people);

  return (
    <section className="card" id="set-up">
      <div className="card-head">
        <h2>{onCancel ? "New payroll" : "Set up payroll"}</h2>
        {onCancel && (
          <button type="button" className="btn btn-ghost btn-small" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="muted">{onCancel ? "Its own team, balance and approvers. Up to 30 people each." : "Your team's money sits in the payroll balance until team members collect their pay."}</p>
      {!conn && <Notice tone="info">Your wallet is your sign-in. Connect it above to set up payroll: you'll be the first approver.</Notice>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            const { txHash, payrollId } = await payday.createPayroll(conn.wallet, { name: name.trim(), token, approvers: list, approvalsNeeded: n, people });
            setRows([]);
            onCreated(payrollId, people.length);
            return txHash;
          });
        }}
      >
        <Field label="Team name" hint="Shown at the top of PayDay, like Northwind Studio. Kept in this browser." error={touched ? errors.name : null}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Northwind Studio" maxLength={40} />
        </Field>
        <div className="field">
          <span className="field-label">Pay people in</span>
          <Choice name="token" value={token.id} options={TOKENS.map((t) => ({ id: t.id, label: t.label, hint: t.blurb }))} onChange={(id) => setToken(tokenById(id))} />
        </div>
        <Field label="Approvers" hint="Wallet addresses, one per line. You're filled in; add anyone else who should OK adding or removing team members and moving money out." error={touched ? errors.approvers : null}>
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
        <p className="field-hint" data-testid="approvals-line">
          <strong>1 of {max} approve changes:</strong> any one approver can add or stop team members and move money out. Needing two or more signatures is coming;
          the contract already supports it.
        </p>
        <div className="field">
          <span className="field-label">Team members</span>
          <p className="muted small" style={{ margin: 0 }}>
            Optional. Listed now, they can start up to {MAX_BACK_DAYS} days back; anyone added later starts today or later.
          </p>
          <ImportPeople imp={imp} />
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
            + Add a team member
          </button>
        </div>
        {people.length > 0 && (
          <p className="sentence">
            Earned so far, everyone: <strong>{money(owedNow, token)}</strong>.{" "}
            {owedNow > 0n ? "After you create the payroll, add at least this much, plus PayDay's fee, so it can be collected right away." : "Nothing is owed yet."}
          </p>
        )}
        <WillAdd rows={rows} people={people} peopleOk={peopleOk} waiting={imp.waiting} token={token} />
        {touched && importRefused && (
          <div data-testid="import-held">
            <Notice tone="error">
              Your spreadsheet wasn't imported, so nobody from it would be on this payroll. Fix the rows it names above and import again, or press Clear
              there to set up without it.
            </Notice>
          </div>
        )}
        <p className="review">Your wallet signs each step. Nothing is sent without your wallet's approval.</p>
        <PendingImport imp={imp} touched={touched} />
        <button className="btn btn-primary" disabled={blocked}>{label("Create payroll")}</button>
      </form>
      {result}
    </section>
  );
}

// ---- the team home ----

/** PayDay's fee as read from the chain; `bps` is the 5% cap until it is read, and nothing says "covered" before then. */
type Fee = { bps: number; known: boolean; failed: boolean };
const FEE_UNREAD = "Couldn't read PayDay's fee from the chain, so this page can't say whether the balance covers pay. Reload to try again.";

function Strip({ payroll, fee, now }: { payroll: Payroll; fee: Fee; now: number }) {
  const feeBps = fee.bps;
  const people = planPeople(payroll);
  const next = upcoming(people, payroll.balance, feeBps, now, 1)[0];
  // Shortfalls round up to the cent: adding exactly the amount shown is enough.
  const list: Todo[] = todos(people, payroll.balance, feeBps, now, (a) => moneyUp(a, payroll.token)).filter((t) => fee.known || t.id === "add");
  const short = fee.known && (next ? !next.covered : needAt(people, feeBps, now, now) > payroll.balance);
  return (
    <section className={`strip ${short ? "strip-short" : ""}`} data-testid="strip">
      <div className="strip-main">
        {next ? (
          <>
            <span>Next payday <strong className="nowrap">{dayLabel(next.date)}</strong></span>
            <span className="sep" aria-hidden>·</span>
            {fee.known && (
              <>
                <span className="nowrap">{money(next.due, payroll.token)} due</span>
                <span className="sep" aria-hidden>·</span>
              </>
            )}
            {!fee.known ? (
              <span className="muted nowrap">{fee.failed ? "Fee not read" : "Checking the fee…"}</span>
            ) : next.covered ? (
              <span className="ok-text nowrap">Covered ✓</span>
            ) : (
              <span className="short-text nowrap">Short {moneyUp(-next.balanceAfter, payroll.token)} ✗</span>
            )}
          </>
        ) : (
          <span>No paydays scheduled. Add a team member to start paying.</span>
        )}
      </div>
      {fee.failed && <p className="small" style={{ margin: "6px 0 0" }}>{FEE_UNREAD}</p>}
      {list.length > 0 && (
        <div className="todos">
          {list.map((t) => (
            <button key={t.id} type="button" className="todo" onClick={() => goTo(t.id === "add" ? "add-member" : "add-funds")}>
              {t.text}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Tiles({ payroll, fee, now }: { payroll: Payroll; fee: Fee; now: number }) {
  const feeBps = fee.bps;
  const owed = payroll.people.reduce((s, p) => s + p.owed, 0n);
  const paid = payroll.people.reduce((s, p) => s + p.paid, 0n);
  const next = upcoming(planPeople(payroll), payroll.balance, feeBps, now, 1)[0];
  const t = payroll.token;
  const sub = balanceLine({ people: planPeople(payroll), balance: payroll.balance, feeBps, feeKnown: fee.known, now, nextPayday: !!next, owed });
  return (
    <div className="tiles">
      <Tile testId="tile-balance" label={dollarTag(t) ? `Balance (${dollarTag(t)})` : "Balance"} value={money(payroll.balance, t)} sub={sub} />
      <Tile testId="tile-owed" label="Owed now" value={money(owed, t)} sub="Ready to collect" />
      <Tile testId="tile-paid" label="Paid to date" value={money(paid, t)} sub="Collected by the team" />
      <Tile testId="tile-next" label="Next payday" value={next ? dayLabel(next.date) : "None"} sub={!next ? "No one scheduled" : fee.known ? `${money(next.due, t)} due` : "Due amount after the fee is read"} />
    </div>
  );
}

function Upcoming({ payroll, fee, now }: { payroll: Payroll; fee: Fee; now: number }) {
  const feeBps = fee.bps;
  const people = planPeople(payroll);
  const rows = upcoming(people, payroll.balance, feeBps, now, 4);
  const firstShort = fee.known ? rows.find((r) => !r.covered) : undefined;
  const heldNow = needAt(people, feeBps, now, now) - owedWithFee(people, feeBps);
  const t = payroll.token;
  return (
    <section className="card" aria-label="Upcoming paydays">
      <div className="card-head">
        <h2>Upcoming</h2>
        {rows.length > 0 && fee.known && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() =>
              download(
                "payday-top-up-reminders.ics",
                topUpReminders(upcoming(people, payroll.balance, feeBps, now, 12).map((u) => ({ date: u.date, dueText: money(u.due, t) })), { payrollName: payroll.name, appUrl: appUrl() }),
                "text/calendar",
              )
            }
          >
            Add top-up reminders to my calendar
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="muted">No paydays coming up. Add a team member and their paydays show here, with what each costs.</p>
      ) : (
        <>
          <table className="data">
            <thead>
              <tr>
                <th>Payday</th>
                <th className="num">Pay</th>
                <th className="num">Fee{fee.known ? ` (${pct(feeBps)})` : ""}</th>
                <th className="num">Due</th>
                <th className="num">Balance after</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date} className={!fee.known || r.covered ? "" : "row-short"}>
                  <td className="cell-main">
                    <strong className="nowrap">{dayLabel(r.date)}</strong>
                    {r === firstShort && <span className="runs-out"><Chip tone="red">Runs out {monthDay(r.date)}</Chip></span>}
                    <span className="member-addr" style={{ fontFamily: "inherit" }}>{r.people.map((x) => (x.startsWith("addr_") ? shortAddress(x) : x)).join(", ")}</span>
                  </td>
                  <td className="num" data-label="Pay">{money(r.pay, t)}</td>
                  <td className="num" data-label="Fee">{fee.known ? money(r.fee, t) : "—"}</td>
                  <td className="num" data-label="Due">{fee.known ? money(r.due, t) : "—"}</td>
                  <td className="num" data-label="Balance after">{!fee.known ? "—" : r.balanceAfter < 0n ? moneyUp(r.balanceAfter, t) : money(r.balanceAfter, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {fee.known ? (
            <p className="muted small" style={{ margin: "8px 0 0" }}>
              Due is pay plus PayDay's {pct(feeBps)} fee. Balance after is what's left once everyone paid by that day can collect, in any order. Until the people
              listed first collect, the payroll also holds their pay at PayDay's highest possible fee (5%), so a fee change can never leave them short
              {heldNow > 0n ? ` (${money(heldNow, t)} held today).` : "."}
            </p>
          ) : (
            <p className="muted small" style={{ margin: "8px 0 0" }}>{fee.failed ? FEE_UNREAD : "Reading PayDay's fee…"}</p>
          )}
        </>
      )}
    </section>
  );
}

/** A member's status chip. Nothing says "Waiting for funds" until PayDay's fee is read (it could be wrong either way). */
function statusOf(p: Person, payroll: Payroll, fee: Fee, now: number): { tone: "green" | "amber" | "blue" | "grey"; text: string } {
  if (p.end !== undefined) return { tone: "grey", text: p.end <= now ? "Pay stopped" : "Stopping" };
  if (p.owed > 0n && fee.known && needToCollectAt(planPeople(payroll), p.index, fee.bps, now, now) > payroll.balance) return { tone: "amber", text: "Waiting for funds" };
  if (p.owed > 0n) return { tone: "blue", text: "Ready to collect" };
  return { tone: "green", text: "Active" };
}

function MemberRow({ p, payroll, conn, fee, now, onChange, open, onToggle }: {
  p: Person;
  payroll: Payroll;
  conn: Connected | null;
  fee: Fee;
  now: number;
  onChange: () => void;
  /** This person's Manage panel is open (one at a time, kept by Members). */
  open: boolean;
  onToggle: () => void;
}) {
  const { blocked, label, run, result, hasResult } = useAction("Done.", { on: payroll.id });
  const stopped = p.end !== undefined;
  const removable = stopped && p.end! <= now - 30_000 && p.owed === 0n;
  const status = statusOf(p, payroll, fee, now);
  const who = displayName(p.address, p.name);
  const first = p.name?.trim() ? p.name.trim().split(" ")[0] : "them";
  const panelId = `manage-${p.index}-${p.address.slice(-8)}`;
  const act = (fn: (w: Connected["wallet"]) => Promise<string>, done: string) =>
    run(async () => {
      if (!conn) throw new Error(needWallet);
      const hash = await fn(conn.wallet);
      onChange();
      return hash;
    }, done);
  const close = () => {
    onToggle();
    document.getElementById(`${panelId}-btn`)?.focus();
  };
  return (
    <>
      <tr>
        <td className="cell-main">
          <div className="member">
            <Avatar name={p.name} address={p.address} />
            <div style={{ minWidth: 0 }}>
              <span className="member-name">{who}</span>
              <span className="member-addr" title={p.address}>{shortAddress(p.address)}</span>
            </div>
          </div>
        </td>
        <td data-label="Pay">
          <span>
            <span className="nowrap">{money(p.amount, payroll.token)}</span> <span className="muted small nowrap">{cadence(p.start, p.periodMs)}</span>
          </span>
        </td>
        <td className="num" data-label="Paid to date">{money(p.paid, payroll.token)}</td>
        <td className="num" data-label="Ready to collect">{money(p.owed, payroll.token)}</td>
        <td data-label="Status"><Chip tone={status.tone}>{status.text}</Chip></td>
        <td className="actions-cell">
          <button type="button" id={`${panelId}-btn`} className={`btn btn-small ${open ? "btn-manage-on" : ""}`} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
            Manage<span className="sr-only"> {who}</span>
          </button>
        </td>
      </tr>
      {open && (
        <tr className="manage-row">
          <td colSpan={6} className="cell-main">
            <section
              id={panelId}
              className="manage"
              role="region"
              aria-label={`Manage ${who}`}
              data-testid="manage-panel"
              onKeyDown={(e) => {
                if (e.key === "Escape") close();
              }}
            >
              <div className="manage-head">
                <strong>{who}</strong>
                <button type="button" className="btn btn-ghost btn-small" onClick={close}>Close</button>
              </div>
              <dl className="manage-facts">
                <div>
                  <dt>Wallet</dt>
                  <dd className="mono">
                    {p.address} <CopyButton text={p.address} label="Copy" />
                  </dd>
                </div>
                <div>
                  <dt>Pay</dt>
                  <dd>{money(p.amount, payroll.token)} {cadence(p.start, p.periodMs)}</dd>
                </div>
                <div>
                  <dt>Started</dt>
                  <dd>{dayLabel(p.start)}</dd>
                </div>
                {stopped && (
                  <div>
                    <dt>Pay ends</dt>
                    <dd>{dayLabel(p.end!)}</dd>
                  </div>
                )}
                <div>
                  <dt>Paid to date</dt>
                  <dd>{money(p.paid, payroll.token)}</dd>
                </div>
                <div>
                  <dt>Ready to collect</dt>
                  <dd>{money(p.owed, payroll.token)}</dd>
                </div>
              </dl>
              <div className="manage-actions">
                {!stopped && (
                  <div className="manage-action">
                    <button type="button" className="btn btn-small" disabled={blocked} onClick={() => act((w) => payday.stopPay(w, payroll, p), `Pay stopped for ${who}. They can still collect pay for the periods they completed, if the balance covers it.`)}>
                      {label("Stop pay")}
                    </button>
                    <span className="muted small">Ends {first === "them" ? "their" : `${first}'s`} pay from today. They keep the pay periods they've completed and can still collect that pay if the balance covers it.</span>
                  </div>
                )}
                {removable && (
                  <div className="manage-action">
                    <button type="button" className="btn btn-small" disabled={blocked} onClick={() => act((w) => payday.removePerson(w, payroll, p), `Removed ${who} from the payroll.`)}>
                      {label("Remove")}
                    </button>
                    <span className="muted small">Takes {first === "them" ? "them" : first} off this payroll. They've collected everything they earned.</span>
                  </div>
                )}
                {stopped && !removable && (
                  <p className="muted small manage-note">
                    Pay stopped. {first === "them" ? "They keep" : `${first} keeps`} the pay periods they completed. Once that pay is collected, you can remove {first === "them" ? "them" : first} here.
                  </p>
                )}
                <div className="manage-action">
                  <button type="button" className="btn btn-small" disabled aria-describedby={`${panelId}-change`}>
                    Change pay
                  </button>
                  <span className="muted small" id={`${panelId}-change`} data-testid="change-pay-note">
                    <Chip tone="grey">Coming soon</Chip> For now: stop their pay here, then add them again under Add a team member at the new amount.
                  </span>
                </div>
              </div>
              {result}
            </section>
          </td>
        </tr>
      )}
      {!open && hasResult && (
        <tr>
          <td colSpan={6} className="cell-main">{result}</td>
        </tr>
      )}
    </>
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
      <p className="muted small" style={{ margin: 0 }}>
        <strong>{payroll.approvalsNeeded} of {payroll.approvers.length} approve changes</strong>, including moving money out. Approvers:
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

/** One key per person, not per place: when someone above is removed, a row keeps its open panel and its message. */
function rowKeys(people: Person[]): string[] {
  const seen = new Map<string, number>();
  return people.map((p) => {
    const who = `${p.address}|${p.amount}|${p.periodMs}|${p.start}`;
    seen.set(who, (seen.get(who) ?? 0) + 1);
    return `${who}|${seen.get(who)}`;
  });
}

function Members({ payroll, conn, fee, now, onChange }: { payroll: Payroll; conn: Connected | null; fee: Fee; now: number; onChange: () => void }) {
  // One Manage panel open at a time; another payroll starts with none open.
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => setOpenKey(null), [payroll.id]);
  const keys = rowKeys(payroll.people);
  return (
    <section className="card" aria-label="Team members">
      <div className="card-head">
        <h2>Team members</h2>
        <Chip tone="blue">{payroll.approvalsNeeded} of {payroll.approvers.length} approve changes</Chip>
      </div>
      {!payroll.mine && (
        <Notice tone="warn">
          {NOT_MINE_LABEL}. You didn't create this payroll in this browser. Its approvers below can move money out of it, so only add funds if you know every one of them.
        </Notice>
      )}
      {payroll.people.length === 0 ? (
        <p className="muted">No one on payroll yet. Add your first team member below.</p>
      ) : (
        <table className="data">
          <thead>
            <tr>
              <th>Team member</th>
              <th>Pay</th>
              <th className="num">Paid to date</th>
              <th className="num">Ready to collect</th>
              <th>Status</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {payroll.people.map((p, i) => (
              <MemberRow
                key={keys[i]}
                p={p}
                payroll={payroll}
                conn={conn}
                fee={fee}
                now={now}
                onChange={onChange}
                open={openKey === keys[i]}
                onToggle={() => setOpenKey((k) => (k === keys[i] ? null : keys[i]))}
              />
            ))}
          </tbody>
        </table>
      )}
      {payroll.people.length > 0 && (
        <p className="muted small" style={{ margin: "8px 0 0" }}>
          Press <strong>Manage</strong> on a team member to stop their pay or remove them. Stop pay ends someone's pay from today. They keep the pay periods they've completed and can still collect that pay if the balance covers it; a period that isn't finished isn't paid. Once they've collected, you can remove them.
        </p>
      )}
      {/* Someone else's payroll: every approver stays in view (they can move its money). Yours folds away. */}
      {payroll.mine ? (
        <details className="details" style={{ marginTop: 10 }}>
          <summary>Approvers</summary>
          <Approvers payroll={payroll} conn={conn} />
        </details>
      ) : (
        <Approvers payroll={payroll} conn={conn} />
      )}
    </section>
  );
}

function AddMember({ conn, token, payroll, fee, onChange }: { conn: Connected | null; token: Token; payroll: Payroll | null; fee: Fee; onChange: () => void }) {
  const feeBps = fee.bps;
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [freq, setFreq] = useState<Frequency>("weekly");
  const [start, setStart] = useState(today);
  const [touched, setTouched] = useState(false);
  // How often and the start day stay: the next person is often paid the same way.
  const clearForm = () => {
    setName("");
    setAddress("");
    setAmount("");
    setTouched(false);
  };
  useEffect(clearForm, [payroll?.id]);
  const { blocked, label, run, result } = useAction("Added.", { on: payroll?.id, sent: clearForm });

  const value = parseMoney(amount, token);
  const startMs = start ? dayStart(start) : NaN;
  const errors = {
    name: name.trim() ? null : "Who are you paying?",
    address: isPreprodAddress(address) ? null : isMainnetAddress(address) ? MAINNET_ADDRESS_TEXT : "Paste their wallet address. Ask them for it; it starts with addr_test1.",
    amount: value ? null : token.dollars ? "Enter an amount, like 1,200 or 62.50." : `Enter an amount in ${coinName(token)}, like 250.`,
    start: start && start >= today() ? null : "Pick today or a later date.",
  };
  const valid = Object.values(errors).every((x) => !x);
  const ms = periodMs(freq);
  const first = Number.isFinite(startMs) ? startMs + ms : NaN;
  const who = name.trim() || "this team member";
  const now = Date.now();
  // The team's next payday, as a quick pick (adding later can't start in the past).
  const teamNext = payroll ? Math.min(...payroll.people.flatMap((p) => paydaysOf({ ...p, owed: p.owed }, now, now + 60 * DAY, 1)), Infinity) : Infinity;
  const quick = [{ label: "Today", value: today() }, ...(Number.isFinite(teamNext) ? [{ label: "Team's next payday", value: localDate(teamNext) }] : [])];
  // Warn, never block: would this person push the balance under 30 days of pay?
  const under30 =
    valid && payroll && value && fee.known
      ? !coversDays([...planPeople(payroll), { address, amount: value, periodMs: ms, start: Math.max(startMs, now), owed: 0n }], payroll.balance, feeBps, now)
      : false;

  return (
    <section className="card" id="add-member">
      <h2>Add a team member</h2>
      <p className="muted small">They're paid on schedule and collect it from their own wallet, whenever they like. {ADDED_LATER_NOTE.replace("People", "Team members")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            if (!payroll) throw new Error("Set up your payroll first.");
            rememberName(address.trim(), name);
            const hash = await payday.addPerson(conn.wallet, payroll.id, { address: address.trim(), amount: value!, periodMs: ms, start: startMs, approvalsNeeded: payroll.approvalsNeeded, token: payroll.token });
            clearForm();
            onChange();
            return hash;
          });
        }}
      >
        <Field label="Name" hint="Kept in this browser only, so you see names instead of wallet addresses." error={touched ? errors.name : null}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Priya Nair" maxLength={60} autoComplete="off" />
        </Field>
        <Field label="Their wallet address" hint="They copy it from their wallet's Receive screen. It starts with addr_test1." error={touched ? errors.address : null}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="addr_test1…" spellCheck={false} autoComplete="off" />
        </Field>
        <div className="row row-2">
          <Field label="Pay each payday" hint={`PayDay's ${fee.known ? `${pct(feeBps)} ` : ""}fee comes from the balance, not their pay.`} error={touched ? errors.amount : null}>
            <div className="money-input">
              {token.dollars && <span aria-hidden>$</span>}
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={token.dollars ? "e.g. 1,200" : "e.g. 250"} />
              {!token.dollars && <span aria-hidden>{coinName(token)}</span>}
            </div>
          </Field>
          <Field label="Starts" hint={Number.isFinite(first) && !(touched && errors.start) ? `First payday: ${dayLabel(first)}.` : "Today or later."} error={touched ? errors.start : null}>
            <DateField label="Start date" value={start} min={today()} onChange={setStart} quick={quick} />
          </Field>
        </div>
        <div className="field">
          <span className="field-label">How often</span>
          <Choice name="freq" value={freq} options={FREQUENCIES.map((f) => ({ id: f.id, label: f.label }))} onChange={setFreq} />
          <MonthlyHint freq={freq} />
        </div>
        {value !== null && Number.isFinite(first) && (
          <p className="review">
            Review before you sign: pay <strong>{who}</strong> <strong>{money(value, token)}</strong> {cadence(first, ms)}, first payday {dayLabel(first)}, to the wallet{" "}
            <span className="mono nowrap" title={address.trim()}>{isPreprodAddress(address) ? shortAddress(address.trim()) : "…"}</span>. Check that address with {who}: pay sent
            to the wrong wallet can't be taken back. Your wallet asks you to sign; nothing is sent until you do.
          </p>
        )}
        {under30 && (
          <Notice tone="warn">After adding {who}, the balance covers less than 30 days of pay. You can still add them; add funds soon.</Notice>
        )}
        <button className="btn btn-primary" disabled={blocked}>{label(`Add ${name.trim() ? name.trim().split(" ")[0] : "team member"}`)}</button>
      </form>
      {result}
    </section>
  );
}

function AddFunds({ conn, payroll, token, fee, onChange, startNew }: { conn: Connected | null; payroll: Payroll | null; token: Token; fee: Fee; onChange: () => void; startNew?: () => void }) {
  const currency = currencyOf(token);
  const feeBps = fee.bps;
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const clearForm = () => {
    setAmount("");
    setTouched(false);
  };
  useEffect(() => {
    setConfirmed(false);
    clearForm();
  }, [payroll?.id]);
  const { blocked: sending, label, run, result } = useAction("Funds added.", { on: payroll?.id, sent: clearForm });
  const value = parseMoney(amount, token);
  const err = value ? null : "Enter an amount, like 1,000.";
  const blocked = payroll ? fundBlocked(payroll, confirmed) : null;
  const now = Date.now();
  const firstShort = payroll ? upcoming(planPeople(payroll), payroll.balance, feeBps, now, 12).find((u) => !u.covered) : undefined;
  const owedNow = payroll ? needAt(planPeople(payroll), feeBps, now, now) : 0n;
  // "How much is enough?" Each pick fills the amount; the fee is included. None until the fee is read.
  const picks = payroll && fee.known ? fundingPicks(planPeople(payroll), payroll.balance, feeBps, now) : [];

  return (
    <section className="card" id="add-funds">
      <h2>Add funds</h2>
      {payroll ? (
        <p className="muted small">
          Balance <strong>{money(payroll.balance, payroll.token)}</strong>.{" "}
          {!fee.known
            ? fee.failed
              ? FEE_UNREAD
              : "Reading PayDay's fee…"
            : owedNow > payroll.balance
              ? `Add at least ${moneyUp(owedNow - payroll.balance, payroll.token)} so everyone can collect what's ready now.`
              : firstShort
                ? `Covers pay until ${dayLabel(firstShort.date)}; add ${moneyUp(-firstShort.balanceAfter, payroll.token)} to cover that payday.`
                : "Covers every payday in the next few weeks."}
        </p>
      ) : (
        <p className="muted small">Add money so your team can collect their pay.</p>
      )}
      {payroll && currency && (
        <p className="small currency-line" data-testid="pays-in">
          This payroll pays in <strong>{currency}</strong>. To pay in another currency,{" "}
          {startNew ? (
            <button type="button" className="linkish" onClick={startNew}>start a new payroll</button>
          ) : (
            "start a new payroll"
          )}
          .
        </p>
      )}
      {picks.length > 0 && (
        <div className="picks" aria-label="How much to add">
          <span className="muted small">Add enough for:</span>
          {picks.map((k) => (
            <button key={k.id} type="button" className="todo" onClick={() => setAmount(plainUnitsUp(k.amount, token))}>
              {k.label}: {moneyUp(k.amount, token)}
            </button>
          ))}
        </div>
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
            clearForm();
            onChange();
            return hash;
          });
        }}
      >
        <Field label="Amount" hint="From your wallet into the payroll balance. Your wallet asks you to sign." error={touched ? err : null}>
          <div className="money-input">
            {token.dollars && <span aria-hidden>$</span>}
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={token.dollars ? "e.g. 1,000" : "e.g. 500"} />
            {!token.dollars && <span aria-hidden>{coinName(token)}</span>}
          </div>
        </Field>
        <button className="btn btn-primary" disabled={sending}>{label(currency ? `Add ${currency}` : "Add funds")}</button>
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

/** The preprod demo's "Get 1,000 demo dollars", shown only when this server's faucet is on. */
function TestDollars({ conn, onGot }: { conn: Connected | null; onGot: () => void }) {
  const [dollars, setDollars] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  useEffect(() => {
    if (!demoMode) faucetStatus().then((s) => setDollars(s.enabled ? s.dollars : 0));
  }, []);
  if (!dollars || !conn) return null;
  const label = `Get ${dollars.toLocaleString("en-US")} demo dollars`;
  return (
    <section className="card">
      <h2>Demo dollars</h2>
      <p className="muted">
        This demo runs on Cardano's Preprod, the step before mainnet, and pays in pdUSD, a dollar PayDay made for the demo. It can't be exchanged for US dollars. Get {dollars.toLocaleString("en-US")} for this wallet to add funds to a payroll, once a day.
      </p>
      {USDM && (
        <p className="muted small" data-testid="usdm-source">
          Paying in USDM instead? On Preprod it's called {USDM.ticker} and comes from Moneta, not from this button:{" "}
          <a href="https://tusdm.moneta.global/" target="_blank" rel="noopener noreferrer">tusdm.moneta.global</a>.
        </p>
      )}
      <button
        type="button"
        className="btn"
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
          Sent {dollars.toLocaleString("en-US")} demo dollars to this wallet. Your wallet may take a minute to show them. <VerifyLink txHash={tx} label="Verify on chain" />
        </Notice>
      )}
    </section>
  );
}

/** After setup: how many people the payroll holds, as read back from the chain, against how many were signed for. */
/**
 * After setup: how many people the payroll held at the first chain read that
 * found it, against how many were signed for. Counted once and kept: a person
 * added or removed afterwards is a later change, not a setup that went wrong
 * (review M-1: the notice turned red after the next Add a team member).
 */
function Created({ name, signed, on, names }: { name: string; signed: number; on: number; names: string }) {
  // The form it replaces was long: bring the outcome into view.
  const ref = useRef<HTMLDivElement>(null);
  // A block body: in current Chromium scrollIntoView returns a value, and React would call it as the cleanup.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <div data-testid="created-notice" ref={ref}>
      {on !== signed ? (
        <Notice tone="error">
          {name} is set up, but the chain lists {on} {on === 1 ? "person" : "people"} on it, not the {signed} you signed for. Check the team below and add
          anyone missing.
        </Notice>
      ) : on === 0 ? (
        <Notice tone="ok">{name} is set up, with no team members yet. Add them below.</Notice>
      ) : (
        <Notice tone="ok">
          {name} is set up. {on} {on === 1 ? "person" : "people"} added: {names}.
        </Notice>
      )}
    </div>
  );
}

export default function PayrollScreen({ conn, list, openId, setOpenId, creating, setCreating, loadErr, unread = null, reload, canCreate = false, startNew, readAt = null, reading = false, refresh, feeRead = { bps: null, failed: false } }: {
  conn: Connected | null;
  list: Payroll[];
  openId: string | null;
  setOpenId: (id: string) => void;
  /** "New payroll" pressed: the Set up form instead of the open payroll. */
  creating: boolean;
  setCreating: (on: boolean) => void;
  loadErr: string | null;
  /** The first read of this wallet's payrolls failed, and no read has worked since: its error (App keeps it during Read again). */
  unread?: string | null;
  reload: () => void;
  /** This wallet may start another payroll (it runs one already): "Start another payroll" shows. */
  canCreate?: boolean;
  startNew?: () => void;
  /** When the payrolls were last read from the chain, whether a read is out, and Refresh. */
  readAt?: number | null;
  reading?: boolean;
  refresh?: () => void;
  /** PayDay's fee as the app read it (App reads it once; the payroll cards use it too). */
  feeRead?: { bps: number | null; failed: boolean };
}) {
  // Another number is another, empty Set up form.
  const [formNo, setFormNo] = useState(0);
  // The payroll this screen just set up, and how many people were signed for: its notice counts them on chain.
  // `onChain`/`names`: what the first read that found it held, kept from then on.
  const [created, setCreated] = useState<{ id: string; people: number; onChain?: number; names?: string } | null>(null);
  // PayDay's fee: unknown until read, and said so if the read fails (worst case, 5%, meanwhile).
  const fee: Fee = { bps: feeRead.bps ?? MAX_FEE_BPS, known: feeRead.bps !== null, failed: feeRead.failed };
  const feeBps = fee.bps;
  const runsOne = list.some((p) => p.mine);
  const settingUp = creating || !runsOne;
  const payroll = settingUp && runsOne ? null : (list.find((p) => p.id === openId) ?? null);
  // The first read that finds the new payroll fixes what the setup notice says.
  useEffect(() => {
    if (payroll && created && created.id === payroll.id && created.onChain === undefined)
      setCreated({ ...created, onChain: payroll.people.length, names: payroll.people.map((p) => p.name ?? shortAddress(p.address)).join(", ") });
  }, [payroll, created]);
  const now = Date.now();
  // The first read of this wallet's payrolls failed (review L3, 12-12): with none listed, its error stays, with Read
  // again, and the Set up form waits, so nobody is invited to set up a payroll while theirs can't be read.
  const holdSetUp = unread !== null && list.length === 0;

  return (
    <div className="stack">
      <HowItWorks />
      <Checklist conn={conn} payroll={list.find((p) => p.mine) ?? null} />
      {loadErr && !holdSetUp && <Notice tone="error">{loadErr}</Notice>}
      {holdSetUp && (
        <Notice tone="error">
          {unread}{" "}
          <button type="button" className="btn btn-small" onClick={reload} disabled={reading}>
            Read again
          </button>
        </Notice>
      )}
      {settingUp && (
        // Hidden while held, never unmounted: what was typed (or imported) survives the failed read and Read again (M5 review M1, 12-12).
        <div hidden={holdSetUp}>
          <SetUp
            // A fresh form each time New payroll is pressed.
            key={`${creating ? "new" : "first"}${formNo}`}
            conn={conn}
            onCancel={runsOne ? () => setCreating(false) : undefined}
            onSent={() => {
              setCreating(false);
              setFormNo((n) => n + 1);
            }}
            onCreated={(id, people) => {
              setCreated({ id, people });
              setOpenId(id);
              reload();
            }}
          />
        </div>
      )}
      {payroll && created?.id === payroll.id && created.onChain !== undefined && (
        <Created name={payroll.name} signed={created.people} on={created.onChain} names={created.names ?? ""} />
      )}
      {payroll && (
        <>
          <div className="payroll-head">
            <h1 data-testid="payroll-title">{payroll.mine ? payroll.name : NOT_MINE_LABEL}</h1>
            {currencyOf(payroll.token) && <Chip tone="blue">Pays in {currencyOf(payroll.token)}</Chip>}
          </div>
          <Strip payroll={payroll} fee={fee} now={now} />
          <div className="tiles-wrap">
            <Tiles payroll={payroll} fee={fee} now={now} />
            {refresh && <UpdatedLine at={readAt} reading={reading} onRefresh={refresh} />}
          </div>
          <Upcoming payroll={payroll} fee={fee} now={now} />
          <Members payroll={payroll} conn={conn} fee={fee} now={now} onChange={reload} />
        </>
      )}
      {payroll && (
        <div className="grid-2">
          <AddMember conn={conn} token={payroll.token} payroll={payroll} fee={fee} onChange={reload} />
          <div className="stack">
            <AddFunds conn={conn} payroll={payroll} token={payroll.token} fee={fee} onChange={reload} startNew={canCreate ? startNew : undefined} />
            {takeOutOn && <TakeOut conn={conn} payroll={payroll} feeBps={fee.known ? fee.bps : null} feeFailed={fee.failed} onChange={reload} />}
          </div>
        </div>
      )}
      <TestDollars conn={conn} onGot={reload} />
    </div>
  );
}
