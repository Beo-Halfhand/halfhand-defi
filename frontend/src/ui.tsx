import { useState, type ReactNode } from "react";

import { plainError } from "./lib/errors";
import { short, txUrl } from "./lib/format";
import { useSync } from "./lib/sync";

export function Notice({ tone, children }: { tone: "error" | "info" | "ok" | "warn"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** The plain "Verify" link: opens the payment on the public explorer. */
export function VerifyLink({ txHash, label = "Verify" }: { txHash: string; label?: string }) {
  return (
    <a href={txUrl(txHash)} target="_blank" rel="noreferrer" title="Open this payment on the public Cardano explorer">
      {label} ↗
    </a>
  );
}

/** Chain details, folded away from the main screen. */
export function Details({ rows, txHash }: { rows: [string, string][]; txHash?: string }) {
  return (
    <details className="details">
      <summary>Details</summary>
      <dl>
        {txHash && (
          <div>
            <dt>Transaction</dt>
            <dd className="mono" title={txHash}>{short(txHash, 12, 8)}</dd>
          </div>
        )}
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="mono" title={v}>{v}</dd>
          </div>
        ))}
      </dl>
      {txHash && <VerifyLink txHash={txHash} label="Verify on chain" />}
    </details>
  );
}

/** Run an async action with a busy flag and a plain-words result line. */
export function useAction(doneText = "Done.") {
  const { pending, unsure } = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setTx(null);
    try {
      const hash = await fn();
      if (hash) setTx(hash);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  }
  const result = (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {tx && (
        <Notice tone="ok">
          {doneText} <VerifyLink txHash={tx} label="Verify on chain" />
        </Notice>
      )}
    </>
  );
  // Money buttons stay off while any transaction is confirming: the payroll
  // they'd act on is about to change.
  const blocked = busy || pending !== null;
  const waiting = unsure ? "Checking the network…" : "Confirming on chain…";
  const label = (idle: string) => (busy ? (pending ? waiting : "Check your wallet…") : pending ? waiting : idle);
  return { busy, blocked, label, run, result };
}

/** Lace keeps a site tied to the account that approved it. */
export function SwitchAccountsHelp() {
  return (
    <p className="muted small help">
      <strong>Help:</strong> to switch accounts, remove this site in Lace → Settings → Authorized DApps, then connect again and pick the other account.
    </p>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

/** A row of big tappable choices (radio buttons underneath). */
export function Choice<T extends string>({ name, value, options, onChange }: {
  name: string;
  value: T;
  options: { id: T; label: string; hint?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="choice" role="radiogroup">
      {options.map((o) => (
        <label key={o.id} className={`choice-opt ${value === o.id ? "choice-on" : ""} ${o.disabled ? "choice-off" : ""}`}>
          <input type="radio" name={name} checked={value === o.id} disabled={o.disabled} onChange={() => onChange(o.id)} />
          <span className="choice-label">{o.label}</span>
          {o.hint && <span className="choice-hint">{o.hint}</span>}
        </label>
      ))}
    </div>
  );
}
