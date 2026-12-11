import { useState, type ReactNode } from "react";

import { plainError } from "./lib/errors";
import { short, txUrl } from "./lib/format";
import { endWork, startWork, useSync } from "./lib/sync";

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
  const { pending, unsure, working } = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  // What the success line says is fixed when the action starts: the screen re-reads the chain
  // before it shows, and the row it came from may have changed (after Stop pay
  // the row has an end date, and a label picked from it would read "Removed.").
  const [done, setDone] = useState(doneText);
  async function run(fn: () => Promise<string | void>, text = doneText) {
    // One money action at a time, app-wide: another card's wallet popup may be open.
    if (!startWork()) return;
    setBusy(true);
    setError(null);
    setTx(null);
    setDone(text);
    try {
      const hash = await fn();
      if (hash) setTx(hash);
    } catch (e) {
      setError(plainError(e));
    } finally {
      endWork();
      setBusy(false);
    }
  }
  const result = (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {tx && (
        <Notice tone="ok">
          {done} <VerifyLink txHash={tx} label="Verify on chain" />
        </Notice>
      )}
    </>
  );
  // Money buttons stay off while any transaction is confirming (the payroll
  // they'd act on is about to change), and while any money action is being
  // built or signed, here or on another card.
  const blocked = busy || pending !== null || working;
  const waiting = unsure ? "Checking the network…" : "Confirming on chain…";
  const label = (idle: string) => (busy ? (pending ? waiting : "Check your wallet…") : pending ? waiting : idle);
  return { busy, blocked, label, run, result, hasResult: error !== null || tx !== null };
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

export function Tile({ label, value, sub, testId }: { label: string; value: ReactNode; sub?: ReactNode; testId?: string }) {
  return (
    <div className="tile" data-testid={testId}>
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      {sub && <div className="tile-sub">{sub}</div>}
    </div>
  );
}

export type ChipTone = "green" | "amber" | "red" | "blue" | "grey";
export const Chip = ({ tone, children }: { tone: ChipTone; children: ReactNode }) => <span className={`chip chip-${tone}`}>{children}</span>;

/** "Alex Rivera" → "AR"; an address → its first two letters after the prefix. */
export function initials(name: string | null, address: string): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return address.replace(/^addr_test1/, "").slice(0, 2).toUpperCase();
}

export const Avatar = ({ name, address }: { name: string | null; address: string }) => <span className="avatar" aria-hidden>{initials(name, address)}</span>;

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
