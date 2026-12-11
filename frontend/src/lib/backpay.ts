// People listed when a payroll is set up, and the pay they have already earned.
// Pure functions, no browser state: the Set up form and lib/payday.ts use them.
//
// The contract lets a payroll start with people whose start date is in the
// past (back pay): earned pay counts from the start date, in whole periods.
// People added to a payroll later start no earlier than the moment they are
// added (the contract refuses a past start then), so nobody can cut ahead of
// pay already owed to others. The app caps back pay at MAX_BACK_DAYS.

import { earned, MAX_PAYEES, type Payee } from "payday-off-chain";

import { isPreprodAddress } from "./format";
import { walletKey } from "./payrolls";
import { dayStart } from "./schedule";

export const MAX_BACK_DAYS = 90;
export const ADDED_LATER_NOTE = "People added later start today or later (back pay is only for people listed at setup), so pay already owed to others comes first.";

/** yyyy-mm-dd, `days` after (or before, when negative) the given local date. */
export function addDays(yyyyMmDd: string, days: number): string {
  const d = new Date(`${yyyyMmDd}T12:00:00`);
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local date of `now`, as yyyy-mm-dd. */
export function localDate(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The earliest start date a payroll can be set up with: MAX_BACK_DAYS before today. */
export const earliestStart = (now = Date.now()) => addDays(localDate(now), -MAX_BACK_DAYS);

/** Pay earned by `now` for someone paid `amount` every `periodMs` since `startMs`: whole periods only. */
export function earnedSoFar(amount: bigint, periodMs: number, startMs: number, now = Date.now()): bigint {
  return earned({ address: "", amount, start: startMs, period: periodMs, claimed: 0n, end: null }, now);
}

/** One person on the Set up form, already parsed. */
export type NewPerson = { name: string; address: string; amount: bigint; periodMs: number; start: number };

/** Earned so far by everyone on the list, in total. */
export const totalEarnedSoFar = (people: NewPerson[], now = Date.now()) =>
  people.reduce((s, p) => s + earnedSoFar(p.amount, p.periodMs, p.start, now), 0n);

/** What is wrong with a start date on the Set up form (back pay allowed, up to MAX_BACK_DAYS), or null. */
export function setupStartError(yyyyMmDd: string, now = Date.now()): string | null {
  if (!yyyyMmDd || !Number.isFinite(dayStart(yyyyMmDd))) return "Pick a start date.";
  if (yyyyMmDd < earliestStart(now)) return `Pick a date within the last ${MAX_BACK_DAYS} days.`;
  return null;
}

/** Why this list of people can't go into a new payroll, or null. Checked again just before signing. */
export function setupPeopleError(people: NewPerson[], now = Date.now()): string | null {
  if (people.length > MAX_PAYEES) return `A payroll holds at most ${MAX_PAYEES} people.`;
  const seen = new Set<string>();
  for (const p of people) {
    const who = p.name.trim() || "Someone";
    if (!isPreprodAddress(p.address)) return `${who}'s wallet address isn't on the test network. It starts with addr_test1.`;
    if (seen.has(walletKey(p.address))) return `${who}'s wallet is on the list twice.`;
    seen.add(walletKey(p.address));
    if (p.amount <= 0n) return `${who} needs an amount above zero.`;
    if (!(p.periodMs > 0)) return `${who} needs a pay schedule.`;
    if (!Number.isFinite(p.start) || p.start < dayStart(earliestStart(now))) return `${who}'s start date is more than ${MAX_BACK_DAYS} days back.`;
  }
  return null;
}

/** The payees a new payroll's datum carries: nothing claimed, no end. */
export const toPayees = (people: NewPerson[]): Payee[] =>
  people.map((p) => ({ address: p.address, amount: p.amount, start: p.start, period: p.periodMs, claimed: 0n, end: null }));
