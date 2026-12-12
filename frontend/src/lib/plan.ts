// The team's view of what's coming: the next paydays, what each costs (pay
// plus PayDay's fee), whether the payroll balance covers it, and what to do
// next. Read-only arithmetic over the payroll as the chain holds it.
import { LOWER_SLACK_MS, MAX_FEE_BPS, protocolFee } from "payday-off-chain";
import { TX_WINDOW_MS } from "./txWindow";

const DAY = 86_400_000;

export type PlanPerson = {
  name?: string | null;
  address: string;
  /** Pay per period, in the token's base units. */
  amount: bigint;
  periodMs: number;
  start: number;
  end?: number;
  /** Earned and not yet collected. */
  owed: bigint;
};

export type UpcomingPayday = {
  /** When the pay lands (the end of a period). */
  date: number;
  /** Pay that lands that day. */
  pay: bigint;
  /** PayDay's fee on it (paid from the balance when it's collected). */
  fee: bigint;
  /** pay + fee. */
  due: bigint;
  /** Balance left after it (and everything before it); negative = short. */
  balanceAfter: bigint;
  covered: boolean;
  /** Who is paid that day. */
  people: string[];
};

const dayKey = (t: number) => new Date(t).toDateString();

/**
 * How many paydays (period ends) one person has in (from, to]: counted, not
 * listed, so a tiny pay period (the contract allows any period above zero)
 * costs nothing. The contract counts earned pay the same way, in whole periods.
 */
export function paydayCount(p: PlanPerson, from: number, to: number): number {
  if (!(p.periodMs > 0)) return 0;
  const last = p.end === undefined ? to : Math.min(to, p.end);
  if (last < p.start + p.periodMs) return 0;
  const first = from < p.start ? 1 : Math.floor((from - p.start) / p.periodMs) + 1;
  const end = Math.floor((last - p.start) / p.periodMs);
  return Math.max(0, end - first + 1);
}

/** Paydays (period ends) of one person in (from, to], the first `limit` of them. */
export function paydaysOf(p: PlanPerson, from: number, to: number, limit = 1_000): number[] {
  const out: number[] = [];
  const n = Math.min(paydayCount(p, from, to), limit);
  if (n === 0) return out;
  const first = from < p.start ? 1 : Math.floor((from - p.start) / p.periodMs) + 1;
  for (let k = 0; k < n; k++) out.push(p.start + (first + k) * p.periodMs);
  return out;
}

/** The next local midnight after `t`. */
const nextMidnight = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};

/**
 * One person's paydays in (from, to], a day at a time (local days), the first
 * `days` days: each day's first and last payday and how many land that day.
 */
export function paydayDays(p: PlanPerson, from: number, to: number, days: number): { first: number; last: number; count: number }[] {
  const out: { first: number; last: number; count: number }[] = [];
  let after = from;
  while (out.length < days) {
    const [first] = paydaysOf(p, after, to, 1);
    if (first === undefined) break;
    const dayEnd = Math.min(to, nextMidnight(first) - 1);
    const count = paydayCount(p, after, dayEnd);
    out.push({ first, last: first + (count - 1) * p.periodMs, count });
    after = dayEnd;
  }
  return out;
}

const withFee = (amount: bigint, feeBps: number) => amount + protocolFee(amount, feeBps);

/** Pay already earned and waiting to be collected, with its fee. */
export const owedWithFee = (people: PlanPerson[], feeBps: number) => people.reduce((s, p) => s + withFee(p.owed, feeBps), 0n);

/**
 * What the balance must hold for person `i` (in payroll order) to collect what's
 * ready: their pay and fee, on top of the pay owed to everyone listed before
 * them, which the contract holds back at the highest fee PayDay may ever charge
 * (5%), so a later fee change can't strand it (spec: reserve_before).
 */
export function needToCollect(people: PlanPerson[], i: number, feeBps: number): bigint {
  let need = withFee(people[i].owed, feeBps);
  for (let j = 0; j < i; j++) need += people[j].owed + protocolFee(people[j].owed, MAX_FEE_BPS);
  return need;
}

/**
 * What the balance must hold so everyone can collect what's ready, in any order:
 * the most any one person needs (see needToCollect). At least all pay owed plus
 * its fee; the balance holds this first.
 */
export function readyNowNeed(people: PlanPerson[], feeBps: number): bigint {
  let most = 0n;
  people.forEach((p, i) => {
    if (p.owed === 0n) return;
    const n = needToCollect(people, i, feeBps);
    if (n > most) most = n;
  });
  return most;
}

/**
 * How far past a claim's own time the contract counts the hold on people listed
 * earlier: the transaction's upper bound plus the slack the library allows
 * (off-chain claim: from the clock less 20 s to the clock + this build's window,
 * TX_WINDOW_MS: 10 minutes on Preprod). A payday of theirs inside that window
 * is already held.
 */
export const HOLD_AHEAD_MS = LOWER_SLACK_MS + TX_WINDOW_MS;

/** Everyone's pay owed at `t` if nobody collects first: what's owed now plus each payday in (now, t]. */
export function owedAt(people: PlanPerson[], now: number, t: number): PlanPerson[] {
  return people.map((p) => ({ ...p, owed: p.owed + p.amount * BigInt(paydayCount(p, now, t)) }));
}

/**
 * needToCollect the way the contract counts it for a claim at `t`: person
 * `i`'s own pay owed at `t` with its fee, plus the pay of everyone listed before
 * them, owed at the claim's upper bound, held at the 5% fee cap.
 */
export function needToCollectAt(people: PlanPerson[], i: number, feeBps: number, now: number, t: number): bigint {
  const own = owedAt([people[i]], now, t)[0].owed;
  let need = withFee(own, feeBps);
  for (const p of owedAt(people.slice(0, i), now, t + HOLD_AHEAD_MS)) need += p.owed + protocolFee(p.owed, MAX_FEE_BPS);
  return need;
}

/**
 * What the balance must hold at `t` so everyone can collect everything earned
 * by then, in any order: pay that lands before `t` adds to what is held for the
 * people listed after them, as the contract counts it. Exact if nobody collects
 * before `t`; anyone collecting earlier only lowers it by at least what they took.
 */
export function needAt(people: PlanPerson[], feeBps: number, now: number, t: number): bigint {
  let most = 0n;
  owedAt(people, now, t).forEach((p, i) => {
    if (p.owed === 0n) return;
    const n = needToCollectAt(people, i, feeBps, now, t);
    if (n > most) most = n;
  });
  return most;
}

/**
 * The next `count` paydays across the team. Each row's balance after is the
 * balance less everything the contract holds once that payday's pay lands
 * (needAt), so "covered" means everyone can collect that day, in any order.
 */
export function upcoming(people: PlanPerson[], balance: bigint, feeBps: number, now: number, count = 4): UpcomingPayday[] {
  const days = new Map<string, { date: number; last: number; pay: bigint; fee: bigint; people: string[] }>();
  // The team's first `count` paydays are among each person's first `count` days.
  for (const p of people)
    for (const { first, last, count: n } of paydayDays(p, now, now + 400 * DAY, count)) {
      const k = dayKey(first);
      const d = days.get(k) ?? { date: first, last, pay: 0n, fee: 0n, people: [] };
      d.date = Math.min(d.date, first);
      d.last = Math.max(d.last, last);
      d.pay += p.amount * BigInt(n);
      d.fee += protocolFee(p.amount, feeBps) * BigInt(n);
      d.people.push(p.name || p.address);
      days.set(k, d);
    }
  return [...days.values()]
    .sort((a, b) => a.date - b.date)
    .slice(0, count)
    .map(({ last, ...d }) => {
      // Everyone paid that day has been paid by its last payday.
      const left = balance - needAt(people, feeBps, now, last);
      return { ...d, due: d.pay + d.fee, balanceAfter: left, covered: left >= 0n };
    });
}

/** Whether the balance covers what's owed now plus every payday in the next `days` days (needAt the window's end). */
export function coversDays(people: PlanPerson[], balance: bigint, feeBps: number, now: number, days = 30): boolean {
  return needAt(people, feeBps, now, now + days * DAY) <= balance;
}

export type Todo = { id: "fund" | "add" | "fundOwed"; text: string };

/** Up to 3 things the team should do next, most urgent first. */
export function todos(people: PlanPerson[], balance: bigint, feeBps: number, now: number, fmt: (a: bigint) => string): Todo[] {
  const out: Todo[] = [];
  const active = people.filter((p) => p.end === undefined || p.end > now);
  const owedNow = needAt(people, feeBps, now, now);
  if (owedNow > balance) out.push({ id: "fundOwed", text: `Add funds: ${fmt(owedNow - balance)} more so everyone can collect what's ready` });
  else {
    const next = upcoming(people, balance, feeBps, now, 4).find((u) => !u.covered);
    if (next) out.push({ id: "fund", text: `Add funds: short ${fmt(-next.balanceAfter)} by ${new Date(next.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` });
    else if (balance === 0n) out.push({ id: "fund", text: "Add funds so your team can be paid" });
  }
  if (active.length === 0) out.push({ id: "add", text: "Add a team member" });
  return out.slice(0, 3);
}

export type ChecklistStep = { id: "connect" | "create" | "add" | "fund"; label: string; done: boolean };

export function checklist(s: { connected: boolean; hasPayroll: boolean; hasMember: boolean; funded: boolean }): ChecklistStep[] {
  return [
    { id: "connect", label: "Connect your wallet", done: s.connected },
    { id: "create", label: "Create your payroll", done: s.hasPayroll },
    { id: "add", label: "Add a team member", done: s.hasMember },
    { id: "fund", label: "Add funds", done: s.funded },
  ];
}

export type FundingPick = { id: "now" | "next" | "month"; label: string; amount: bigint };

/**
 * "How much is enough?": what to add so the balance covers what's ready now,
 * then the next payday, then the next 30 days (each with PayDay's fee and the
 * contract's hold on pay that lands in between). Only picks that need money,
 * and only when they differ from the one before.
 */
export function fundingPicks(people: PlanPerson[], balance: bigint, feeBps: number, now: number): FundingPick[] {
  const short = (need: bigint) => (need > balance ? need - balance : 0n);
  const next = upcoming(people, balance, feeBps, now, 1)[0];
  const picks: FundingPick[] = [
    { id: "now", label: "What's ready now", amount: short(needAt(people, feeBps, now, now)) },
    { id: "next", label: "Through the next payday", amount: next ? short(balance - next.balanceAfter) : 0n },
    { id: "month", label: "The next 30 days", amount: short(needAt(people, feeBps, now, now + 30 * DAY)) },
  ];
  const out: FundingPick[] = [];
  for (const p of picks) if (p.amount > 0n && !out.some((o) => o.amount === p.amount)) out.push(p);
  return out;
}

/** The Balance tile's line: nothing to cover when nobody is scheduled and nothing is owed (hand test 12-11). */
export function balanceLine(p: { people: PlanPerson[]; balance: bigint; feeBps: number; feeKnown: boolean; now: number; nextPayday: boolean; owed: bigint }): string {
  if (!p.nextPayday && p.owed === 0n) return "Nothing due";
  if (!p.feeKnown) return "Fee not read yet";
  return coversDays(p.people, p.balance, p.feeBps, p.now) ? "Covers the next 30 days" : "Less than 30 days of pay";
}

/** A payroll's people as the forecasts take them. */
export const planPeople = (p: { people: (PlanPerson & { periodMs: number })[] }): PlanPerson[] =>
  p.people.map((x) => ({ name: x.name, address: x.address, amount: x.amount, periodMs: x.periodMs, start: x.start, end: x.end, owed: x.owed }));

/** What a "Your payrolls" card says about one payroll. */
export type CardFacts = {
  /** The next payday, or null if none is coming. */
  next: number | null;
  /** People still being paid (not stopped, or stopping later). */
  stillPaid: number;
  /** The balance doesn't cover what's ready now or the next payday. Never said before the fee is read. */
  needsFunds: boolean;
  /** No one scheduled and nothing owed. */
  nothingDue: boolean;
};

/** The facts on a payroll's card. "Needs funds" uses the same rule as the strip above the tiles. */
export function cardFacts(people: PlanPerson[], balance: bigint, fee: { bps: number; known: boolean }, now: number): CardFacts {
  const next = upcoming(people, balance, fee.bps, now, 1)[0];
  const owed = people.reduce((s, p) => s + p.owed, 0n);
  return {
    next: next?.date ?? null,
    stillPaid: people.filter((p) => p.end === undefined || p.end > now).length,
    needsFunds: fee.known && (next ? !next.covered : needAt(people, fee.bps, now, now) > balance),
    nothingDue: !next && owed === 0n,
  };
}

/** "3 people", "1 person", "No one yet", plus how many have stopped. */
export function peopleLine(stillPaid: number, total: number): string {
  if (total === 0) return "No one yet";
  const main = stillPaid === 1 ? "1 person" : `${stillPaid} people`;
  return total > stillPaid ? `${main} (${total - stillPaid} stopped)` : main;
}
