// A date field in the PayDay look: type a date, or pick one from the pop-up
// calendar. Dates the contract won't accept (outside min..max) are greyed out
// and can't be picked. Values are yyyy-mm-dd, local time.
import { useEffect, useRef, useState } from "react";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DOW = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/** "12/16/2026" or "2026-12-16" → "2026-12-16"; anything else as typed. */
export function normalizeDate(text: string): string {
  const t = text.trim();
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return iso(Number(us[3]), Number(us[1]) - 1, Number(us[2]));
  const i = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (i) return iso(Number(i[1]), Number(i[2]) - 1, Number(i[3]));
  return t;
}

/** The days to show for a month: leading blanks, then 1..n. */
export function monthCells(year: number, month: number): (number | null)[] {
  const first = new Date(year, month, 1).getDay();
  const n = new Date(year, month + 1, 0).getDate();
  return [...Array<null>(first).fill(null), ...Array.from({ length: n }, (_, i) => i + 1)];
}

export function DateField({ value, onChange, min, max, quick = [], label }: {
  value: string;
  onChange: (v: string) => void;
  min?: string;
  max?: string;
  quick?: { label: string; value: string }[];
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const base = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : (min ?? new Date().toISOString().slice(0, 10));
  const [view, setView] = useState({ y: Number(base.slice(0, 4)), m: Number(base.slice(5, 7)) - 1 });
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const allowed = (d: string) => (!min || d >= min) && (!max || d <= max);
  const pick = (d: string) => {
    onChange(d);
    setOpen(false);
  };
  const today = (() => {
    const t = new Date();
    return iso(t.getFullYear(), t.getMonth(), t.getDate());
  })();
  const monthKey = (y: number, m: number) => iso(y, m, 1).slice(0, 7);
  const prev = view.m === 0 ? { y: view.y - 1, m: 11 } : { y: view.y, m: view.m - 1 };
  const next = view.m === 11 ? { y: view.y + 1, m: 0 } : { y: view.y, m: view.m + 1 };

  return (
    <div className="datefield" ref={box}>
      <input
        value={value}
        aria-label={label}
        inputMode="numeric"
        placeholder="YYYY-MM-DD"
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => onChange(normalizeDate(e.target.value))}
      />
      <button
        type="button"
        className="cal-btn"
        aria-label={`Open calendar: ${label}`}
        aria-expanded={open}
        onClick={() => {
          if (!open && /^\d{4}-\d{2}-\d{2}$/.test(value)) setView({ y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) - 1 });
          setOpen((o) => !o);
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
      </button>
      {open && (
        <div className="cal-pop" role="dialog" aria-label={`Pick a date: ${label}`}>
          <div className="cal-head">
            <button type="button" className="cal-nav" aria-label="Previous month" disabled={!!min && monthKey(prev.y, prev.m) < min.slice(0, 7)} onClick={() => setView(prev)}>‹</button>
            <strong>{MONTHS[view.m]} {view.y}</strong>
            <button type="button" className="cal-nav" aria-label="Next month" disabled={!!max && monthKey(next.y, next.m) > max.slice(0, 7)} onClick={() => setView(next)}>›</button>
          </div>
          <div className="cal-grid">
            {DOW.map((d) => <span key={d} className="cal-dow">{d}</span>)}
            {monthCells(view.y, view.m).map((d, i) => {
              if (d === null) return <span key={`b${i}`} className="cal-blank" />;
              const v = iso(view.y, view.m, d);
              return (
                <button
                  key={v}
                  type="button"
                  className={`cal-day${v === value ? " cal-on" : ""}${v === today ? " cal-today" : ""}`}
                  disabled={!allowed(v)}
                  aria-label={new Date(view.y, view.m, d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                  aria-pressed={v === value}
                  onClick={() => pick(v)}
                >
                  {d}
                </button>
              );
            })}
          </div>
          {quick.length > 0 && (
            <div className="cal-quick">
              {quick.map((q) => (
                <button key={q.label} type="button" className="btn btn-small" disabled={!allowed(q.value)} onClick={() => pick(q.value)}>
                  {q.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
