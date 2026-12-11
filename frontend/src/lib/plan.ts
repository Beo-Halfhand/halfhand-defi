// The team's view of what's coming: the next paydays, what each costs (pay
// plus PayDay's fee), whether the payroll balance covers it, and what to do
// next. Read-only arithmetic over the payroll as the chain holds it.
import { MAX_FEE_BPS, protocolFee } from "payday-off-chain";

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

/** Paydays (period ends) of one person in (from, to]. */
export function paydaysOf(p: PlanPerson, from: number, to: number): number[] {
  const out: number[] = [];
  if (p.periodMs <= 0) return out;
  let k = from < p.start ? 1 : Math.floor((from - p.start) / p.periodMs) + 1;
  for (let t = p.start + k * p.periodMs; t <= to; t = p.start + ++k * p.periodMs) {
    if (p.end !== undefined && t > p.end) break;
    if (t > from) out.push(t);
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
 * (off-chain quote: now + 20 s + 2 min). A payday of theirs inside that window
 * is already held.
 */
export const HOLD_AHEAD_MS = 140_000;

/** Everyone's pay owed at `t` if nobody collects first: what's owed now plus each payday in (now, t]. */
export function owedAt(people: PlanPerson[], now: number, t: number): PlanPerson[] {
  return people.map((p) => ({ ...p, owed: p.owed + p.amount * BigInt(paydaysOf(p, now, t).length) }));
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
  for (const p of people)
    for (const t of paydaysOf(p, now, now + 400 * DAY)) {
      const k = dayKey(t);
      const d = days.get(k) ?? { date: t, last: t, pay: 0n, fee: 0n, people: [] };
      d.date = Math.min(d.date, t);
      d.last = Math.max(d.last, t);
      d.pay += p.amount;
      d.fee += protocolFee(p.amount, feeBps);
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
