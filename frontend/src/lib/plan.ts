// The team's view of what's coming: the next paydays, what each costs (pay
// plus PayDay's fee), whether the payroll balance covers it, and what to do
// next. Read-only arithmetic over the payroll as the chain holds it.
import { protocolFee } from "payday-off-chain";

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

/** Pay already earned and waiting to be collected, with its fee: the balance holds this first. */
export const owedNowWithFee = (people: PlanPerson[], feeBps: number) => people.reduce((s, p) => s + withFee(p.owed, feeBps), 0n);

/** The next `count` paydays across the team, each with the balance left after it. */
export function upcoming(people: PlanPerson[], balance: bigint, feeBps: number, now: number, count = 4): UpcomingPayday[] {
  const days = new Map<string, { date: number; pay: bigint; fee: bigint; people: string[] }>();
  for (const p of people)
    for (const t of paydaysOf(p, now, now + 400 * DAY)) {
      const k = dayKey(t);
      const d = days.get(k) ?? { date: t, pay: 0n, fee: 0n, people: [] };
      d.date = Math.min(d.date, t);
      d.pay += p.amount;
      d.fee += protocolFee(p.amount, feeBps);
      d.people.push(p.name || p.address);
      days.set(k, d);
    }
  let left = balance - owedNowWithFee(people, feeBps);
  return [...days.values()]
    .sort((a, b) => a.date - b.date)
    .slice(0, count)
    .map((d) => {
      left -= d.pay + d.fee;
      return { ...d, due: d.pay + d.fee, balanceAfter: left, covered: left >= 0n };
    });
}

/** Whether the balance covers what's owed now plus every payday in the next `days` days. */
export function coversDays(people: PlanPerson[], balance: bigint, feeBps: number, now: number, days = 30): boolean {
  let need = owedNowWithFee(people, feeBps);
  for (const p of people) need += BigInt(paydaysOf(p, now, now + days * DAY).length) * withFee(p.amount, feeBps);
  return need <= balance;
}

export type Todo = { id: "fund" | "add" | "fundOwed"; text: string };

/** Up to 3 things the team should do next, most urgent first. */
export function todos(people: PlanPerson[], balance: bigint, feeBps: number, now: number, fmt: (a: bigint) => string): Todo[] {
  const out: Todo[] = [];
  const active = people.filter((p) => p.end === undefined || p.end > now);
  const owedNow = owedNowWithFee(people, feeBps);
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
