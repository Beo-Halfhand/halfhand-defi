// Payment history as records: what happened, to whom, how much, the fee and
// the public receipt. Exports as CSV (a spreadsheet or an accountant) and JSON.
import { txUrl } from "./format";
import type { Token } from "./tokens";

export type ActivityKind = "funding" | "collected" | "change";

export type Activity = {
  kind: ActivityKind;
  /** Plain words: "Added funds", "Collected pay", "Added Priya Nair", "Stopped pay"… */
  label: string;
  time: number;
  /** The team member it concerns (collected pay, added, stopped), if any. */
  member: string | null;
  memberName: string | null;
  /** Money moved, in the token's base units (0 for changes that move none). */
  amount: bigint;
  fee: bigint;
  token: Token;
  payrollName: string;
  /** The public receipt; empty for example data. */
  txHash: string;
};

export const KIND_LABEL: Record<ActivityKind, string> = { funding: "Funding", collected: "Pay collected", change: "Change" };

/**
 * Base units → "1250.00" (no symbol, no grouping), for files. Exact, in the
 * token's own decimals: dollars keep at least the cents, and any part-cent
 * digits (a 0.5% fee of $84.94 is 0.4247), so a file adds up to the chain.
 */
export function plainAmount(a: bigint, t: Token): string {
  const base = 10n ** BigInt(t.decimals);
  const neg = a < 0n ? "-" : "";
  const v = a < 0n ? -a : a;
  let frac = t.decimals ? (v % base).toString().padStart(t.decimals, "0") : "";
  if (t.dollars) frac = frac.replace(/0+$/, "").padEnd(Math.min(2, t.decimals), "0");
  return `${neg}${v / base}${frac ? "." + frac : ""}`;
}

// The money's own short name ("pdUSD", "tUSDM", "tADA"), so an accountant can tell
// two dollar tokens apart; a token the app doesn't know is named by its unit.
const unitName = (t: Token) => (t.id === "ada" ? "tADA" : t.dollars ? t.ticker : t.unit);
const pad = (n: number) => String(n).padStart(2, "0");

// Every date in an export is in the viewer's local time, the same as the
// screen and its month and year filters; each row says its offset from UTC.
/** yyyy-mm-dd in local time. */
export const localDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** HH:MM in local time. */
export const localClock = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** The local offset from UTC at that moment, like "-08:00" (it changes with daylight saving). */
export const utcOffset = (t: number) => {
  const m = -new Date(t).getTimezoneOffset();
  const a = Math.abs(m);
  return `${m < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
};

export function toRows(items: Activity[]) {
  return items.map((a) => ({
    date: localDay(a.time),
    time: localClock(a.time),
    utcOffset: utcOffset(a.time),
    type: KIND_LABEL[a.kind],
    what: a.label,
    payroll: a.payrollName,
    member: a.memberName ?? "",
    memberWallet: a.member ?? "",
    amount: plainAmount(a.amount, a.token),
    fee: plainAmount(a.fee, a.token),
    currency: unitName(a.token),
    transaction: a.txHash,
    receipt: a.txHash ? txUrl(a.txHash) : "",
  }));
}

/** A CSV cell: names are typed by the team, so a leading = + @ (or - not starting a number) can't start a formula. */
function csvCell(v: string): string {
  const safe = /^[=+@\t\r]/.test(v) || /^-(?!\d)/.test(v) ? "'" + v : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(items: Activity[]): string {
  const rows = toRows(items);
  const head = ["date", "time", "utcOffset", "type", "what", "payroll", "member", "memberWallet", "amount", "fee", "currency", "transaction", "receipt"] as const;
  return [head.join(","), ...rows.map((r) => head.map((k) => csvCell(r[k])).join(","))].join("\r\n") + "\r\n";
}

export const toJson = (items: Activity[]) =>
  JSON.stringify({ exportedBy: "PayDay", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, dates: "local time; utcOffset on each record", records: toRows(items) }, null, 2) + "\n";

/** Pay collected this calendar year, per team member, largest first. */
export function yearToDate(items: Activity[], now = Date.now()): { member: string; name: string | null; total: bigint; token: Token }[] {
  const year = new Date(now).getFullYear();
  const by = new Map<string, { member: string; name: string | null; total: bigint; token: Token }>();
  for (const a of items) {
    if (a.kind !== "collected" || !a.member || new Date(a.time).getFullYear() !== year) continue;
    const k = `${a.member}|${a.token.unit}`;
    const e = by.get(k) ?? { member: a.member, name: a.memberName, total: 0n, token: a.token };
    e.total += a.amount;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
}

// ---- periods (month end, year end) ----

export type Period = "all" | "this-month" | "last-month" | "this-year" | "last-year";
export const PERIODS: { id: Period; label: string }[] = [
  { id: "all", label: "All time" },
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "this-year", label: "This year" },
  { id: "last-year", label: "Last year" },
];
/** [from, to) in ms, local time: month end and year end for the books. */
export function periodRange(p: Period, now: Date): [number, number] {
  const y = now.getFullYear();
  const m = now.getMonth();
  if (p === "this-month") return [new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime()];
  if (p === "last-month") return [new Date(y, m - 1, 1).getTime(), new Date(y, m, 1).getTime()];
  if (p === "this-year") return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()];
  if (p === "last-year") return [new Date(y - 1, 0, 1).getTime(), new Date(y, 0, 1).getTime()];
  return [-Infinity, Infinity];
}


/**
 * How far back Payment history reads for a period (unix ms), or undefined for
 * all time: the period's start, or January 1 of this year if that is earlier,
 * since the screen also shows what each person collected this year.
 */
export function readSince(p: Period, now: Date): number | undefined {
  if (p === "all") return undefined;
  return Math.min(periodRange(p, now)[0], new Date(now.getFullYear(), 0, 1).getTime());
}

/**
 * The export's file name, in local time, naming the period it holds:
 * payday-history-2026-11 (a month), payday-history-2026 (a year), or the
 * export day for all time.
 */
export function exportName(p: Period, now: Date): string {
  const [from] = periodRange(p, now);
  if (p === "all") return `payday-history-${localDay(now.getTime())}`;
  const d = new Date(from);
  return p.endsWith("month") ? `payday-history-${d.getFullYear()}-${pad(d.getMonth() + 1)}` : `payday-history-${d.getFullYear()}`;
}
