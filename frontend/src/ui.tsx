import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";

import { plainError } from "./lib/errors";
import { short, txUrl } from "./lib/format";
import { settledOutcome, stillOpen } from "./lib/send";
import { endWork, startWork, useSync } from "./lib/sync";

export function Notice({ tone, children }: { tone: "error" | "info" | "ok" | "warn"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/**
 * While a transaction is confirming: a moving bar, what's happening, and how
 * long it has been, so a wait of a minute never looks frozen (hand test 12-11).
 * The bar is indeterminate: PayDay can't know how far along the network is.
 */
export function Progress({ title, line }: { title: string; line: string }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - start) / 1_000));
  return (
    <div className="progress" data-testid="tx-progress">
      <div className="progress-head">
        <strong>{title}</strong>
        <span className="progress-time" aria-hidden>{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</span>
      </div>
      <div className="progress-bar" role="progressbar" aria-label={title} aria-busy="true">
        <span />
      </div>
      <span className="small">{line}</span>
    </div>
  );
}

/** "Updated just now · Refresh" under the tiles: when the payroll and your wallet were last read, and a way to read them again. */
export function UpdatedLine({ at, reading, onRefresh }: { at: number | null; reading: boolean; onRefresh: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => setNow(Date.now()), [at]);
  const ago = at === null ? null : Math.max(0, now - at);
  const when = ago === null ? "Not read yet" : ago < 60_000 ? "Updated just now" : ago < 3_600_000 ? `Updated ${Math.floor(ago / 60_000)} min ago` : "Updated over an hour ago";
  return (
    <p className="updated muted small" data-testid="updated-line">
      <span>{reading ? "Updating…" : when}</span>
      <span aria-hidden> · </span>
      <button type="button" className="linkish" onClick={onRefresh} disabled={reading}>
        Refresh
      </button>
    </p>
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

/**
 * Run an async action with a busy flag and a plain-words result line.
 *
 * `on`: what the card is about (a payroll's id). A message shows only while
 * the card is about the same thing as when the button was pressed.
 *
 * An unclear answer ("it may still go through, the buttons stay off") is taken
 * away once the chain has settled that payment: the buttons are on again by
 * then. Unless it surely didn't go through, `sent` is called too: the card
 * empties its form, so one more press can't send the same thing twice.
 */
export function useAction(doneText = "Done.", { on = "", sent }: { on?: string; sent?: () => void } = {}) {
  const { pending, unsure, working, version } = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [pressedOn, setPressedOn] = useState(on);
  const [open, setOpen] = useState<string | null>(null);
  // Before the screen is drawn again: the button is never on next to the old form.
  useLayoutEffect(() => {
    const outcome = open === null ? undefined : settledOutcome(open);
    if (outcome === undefined) return;
    setOpen(null);
    setError(null);
    if (outcome !== "gone" && outcome !== "scriptFailed" && pressedOn === on) sent?.();
  }, [open, version]);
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
    setOpen(null);
    setPressedOn(on);
    setDone(text);
    try {
      const hash = await fn();
      if (hash) setTx(hash);
    } catch (e) {
      setError(plainError(e));
      setOpen(stillOpen(e));
    } finally {
      endWork();
      setBusy(false);
    }
  }
  // This action's own transaction is confirming: show the moving bar right here, by the button pressed (the top of the page may be out of view).
  const mine = busy && pending !== null;
  const result = pressedOn === on && (
    <>
      {mine && (
        <Notice tone={unsure ? "warn" : "info"}>
          <Progress
            key={pending}
            title={unsure ? "Checking the network…" : "Confirming on chain…"}
            line={unsure ? "It may still go through. Don't send it again; the buttons come back once PayDay can tell." : "Waiting for the network, usually 20–60 s."}
          />
        </Notice>
      )}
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
  return { busy, blocked, label, run, result, hasResult: pressedOn === on && (mine || error !== null || tx !== null) };
}

/** Wallets keep a site tied to the account that approved it. Said for any wallet (hand test 12-12: it named Lace while signed in with 1AM). */
export function SwitchAccountsHelp() {
  return (
    <p className="muted small help">
      <strong>Help:</strong> to switch accounts, remove this site from your wallet's connected sites, then connect again and pick the other account.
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
