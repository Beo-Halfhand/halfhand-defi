import { useState } from "react";

import type { Connected } from "../App";
import { isPreprodAddress, toLovelace } from "../lib/format";
import { payday } from "../lib/payday";
import { Field, useAction } from "../ui";

const needWallet = "Connect a wallet first.";

function CreateTreasury({ conn }: { conn: Connected | null }) {
  const [name, setName] = useState("");
  const [signers, setSigners] = useState("");
  const [quorum, setQuorum] = useState("1");
  const [touched, setTouched] = useState(false);
  const { busy, run, result } = useAction();

  const list = signers.split(/[\s,]+/).filter(Boolean);
  const badSigner = list.find((a) => !isPreprodAddress(a));
  const q = Number(quorum);
  const errors = {
    name: name.trim() ? null : "Give the treasury a name.",
    signers: list.length === 0 ? "Add at least one signer address." : badSigner ? `Not a Preprod address: ${badSigner.slice(0, 24)}…` : null,
    quorum: Number.isInteger(q) && q >= 1 && q <= Math.max(list.length, 1) ? null : `Quorum must be between 1 and ${Math.max(list.length, 1)}.`,
  };
  const valid = !errors.name && !errors.signers && !errors.quorum;

  return (
    <section className="card">
      <h2>Create a treasury</h2>
      <p className="muted">Signers approve changes to payroll. Quorum is how many of them must sign.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault(); setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            return payday.createTreasury(conn.wallet, { name: name.trim(), signers: list, quorum: q });
          });
        }}
      >
        <Field label="Name" error={touched ? errors.name : null}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme payroll" maxLength={40} />
        </Field>
        <Field label="Signer addresses" hint="One per line. Include your own." error={touched ? errors.signers : null}>
          <textarea rows={3} value={signers} onChange={(e) => setSigners(e.target.value)} placeholder="addr_test1…" spellCheck={false} />
        </Field>
        <Field label="Quorum" error={touched ? errors.quorum : null}>
          <input inputMode="numeric" value={quorum} onChange={(e) => setQuorum(e.target.value)} />
        </Field>
        {conn && list.length === 0 && (
          <button type="button" className="btn btn-ghost" onClick={() => setSigners(conn.address)}>Use my address</button>
        )}
        <button className="btn btn-primary" disabled={busy}>{busy ? "Waiting for wallet…" : "Create treasury"}</button>
      </form>
      {result}
    </section>
  );
}

function AddPayee({ conn }: { conn: Connected | null }) {
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [period, setPeriod] = useState("30");
  const [start, setStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [touched, setTouched] = useState(false);
  const { busy, run, result } = useAction();

  const lovelace = toLovelace(amount);
  const days = Number(period);
  const errors = {
    address: isPreprodAddress(address) ? null : "Enter the payee's Preprod address (starts with addr_test1).",
    amount: lovelace ? null : "Enter an amount in ADA, like 250 or 12.5.",
    period: Number.isInteger(days) && days >= 1 && days <= 366 ? null : "Period is a whole number of days, 1 to 366.",
    start: start ? null : "Pick a start date.",
  };
  const valid = Object.values(errors).every((x) => !x);

  return (
    <section className="card">
      <h2>Add a payee</h2>
      <p className="muted">They earn a fixed amount each period from the start date and claim it themselves.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault(); setTouched(true);
          if (!valid) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            return payday.addPayee(conn.wallet, {
              address: address.trim(), amountPerPeriod: lovelace!, periodDays: days, start: new Date(start).getTime(),
            });
          });
        }}
      >
        <Field label="Payee address" error={touched ? errors.address : null}>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="addr_test1…" spellCheck={false} />
        </Field>
        <div className="row">
          <Field label="ADA per period" error={touched ? errors.amount : null}>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="250" />
          </Field>
          <Field label="Period (days)" error={touched ? errors.period : null}>
            <input inputMode="numeric" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          <Field label="Starts" error={touched ? errors.start : null}>
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
        </div>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Waiting for wallet…" : "Add payee"}</button>
      </form>
      {result}
    </section>
  );
}

function TopUp({ conn }: { conn: Connected | null }) {
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const { busy, run, result } = useAction();
  const lovelace = toLovelace(amount);
  const err = lovelace ? null : "Enter an amount in ADA, like 1000.";

  return (
    <section className="card">
      <h2>Top up</h2>
      <p className="muted">Add ADA to the treasury so payees can claim.</p>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault(); setTouched(true);
          if (err) return;
          run(async () => {
            if (!conn) throw new Error(needWallet);
            return payday.topUp(conn.wallet, lovelace!);
          });
        }}
      >
        <Field label="Amount (ADA)" error={touched ? err : null}>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1000" />
        </Field>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Waiting for wallet…" : "Top up"}</button>
      </form>
      {result}
    </section>
  );
}

export default function Team({ conn }: { conn: Connected | null }) {
  return (
    <div className="stack">
      <CreateTreasury conn={conn} />
      <AddPayee conn={conn} />
      <TopUp conn={conn} />
    </div>
  );
}
