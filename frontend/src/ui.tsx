import { useState, type ReactNode } from "react";

import { plainError } from "./lib/errors";
import { short, txUrl } from "./lib/format";

export function Notice({ tone, children }: { tone: "error" | "info" | "ok" | "warn"; children: ReactNode }) {
  return <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a className="mono" href={txUrl(hash)} target="_blank" rel="noreferrer" title={hash}>
      {short(hash)} ↗
    </a>
  );
}

/** Run an async action with a busy flag and a plain-words result line. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setError(null); setTx(null);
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
      {tx && <Notice tone="ok">Sent. <TxLink hash={tx} /> It shows up on the explorer in about 20 seconds.</Notice>}
    </>
  );
  return { busy, run, result };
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
