// The pot arithmetic, mirrored from on-chain/lib/payroll/rules.ak so the app
// builds transactions the validator accepts and shows people the same numbers
// the chain will check. Integer maths throughout; every division rounds down.

import type { PayUnit, Payee } from "./data.js";

export const MAX_FEE_BPS = 500;
export const BPS = 10_000n;
export const MAX_PAYEES = 30;
export const MAX_MEMBERS = 20;
export const ADA_POT_FLOOR = 20_000_000n;

/** Pay earned by `t`: whole periods only, stopping at `end`. */
export function earned(p: Payee, t: number): bigint {
  const until = p.end !== null && p.end < t ? p.end : t;
  if (until <= p.start) return 0n;
  return BigInt(Math.floor((until - p.start) / p.period)) * p.amount;
}

export function owed(p: Payee, t: number): bigint {
  const o = earned(p, t) - p.claimed;
  return o > 0n ? o : 0n;
}

export const owedTotal = (ps: Payee[], t: number) => ps.reduce((s, p) => s + owed(p, t), 0n);

/** The protocol fee on a claim: floor(amount × bps / 10 000). */
export const protocolFee = (amount: bigint, feeBps: number) => (amount * BigInt(feeBps)) / BPS;

/** A claim must owe at least one unit of fee unless it settles all that is earned. */
export const claimSizeOk = (amount: bigint, feeBps: number, settles: boolean) =>
  feeBps === 0 || amount * BigInt(feeBps) >= BPS || settles;

/** What must stay in the pot for one payee: owed plus its fee at the cap. */
export function reserve(p: Payee, t: number): bigint {
  const o = owed(p, t);
  return o + protocolFee(o, MAX_FEE_BPS);
}

export const reserveTotal = (ps: Payee[], t: number) => ps.reduce((s, p) => s + reserve(p, t), 0n);
export const reserveBefore = (ps: Payee[], index: number, t: number) => reserveTotal(ps.slice(0, index), t);
export const unitFloor = (u: PayUnit) => (u.policy === "" ? ADA_POT_FLOOR : 0n);

/**
 * How much payee `index` can claim now: everything owed at `now`, cut down if
 * the pot can't cover it on top of what earlier payees are owed at `upper`
 * (seniority). Returns the amount, its fee, and whether a top-up is needed.
 */
export function claimable(
  payees: Payee[],
  index: number,
  potUnits: bigint,
  feeBps: number,
  now: number,
  upper: number,
): { amount: bigint; fee: bigint; owed: bigint; short: boolean } {
  const p = payees[index];
  const due = owed(p, now);
  const free = potUnits - reserveBefore(payees, index, upper);
  // Largest amount a with a + fee(a) <= free.
  let amount = due;
  if (amount + protocolFee(amount, feeBps) > free) {
    amount = free > 0n ? (free * BPS) / (BPS + BigInt(feeBps)) : 0n;
    while (amount > 0n && amount + protocolFee(amount, feeBps) > free) amount -= 1n;
    if (amount > due) amount = due;
  }
  const settles = amount === due;
  if (amount > 0n && !claimSizeOk(amount, feeBps, settles)) amount = 0n;
  return { amount, fee: protocolFee(amount, feeBps), owed: due, short: amount < due };
}

/** What the team may take out now: the pot less every reserve and the ADA floor. */
export function withdrawable(payees: Payee[], unit: PayUnit, potUnits: bigint, upper: number): bigint {
  const keep = reserveTotal(payees, upper) + unitFloor(unit);
  return potUnits > keep ? potUnits - keep : 0n;
}
