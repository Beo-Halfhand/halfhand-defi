import { describe, expect, it } from "vitest";

import { claimable, owed as chainOwed, protocolFee, UPPER_MS, type Payee } from "payday-off-chain";

import { balanceLine, cardFacts, checklist, coversDays, HOLD_AHEAD_MS, needAt, peopleLine, needToCollect, owedAt, paydayCount, readyNowNeed, paydaysOf, todos, upcoming, type PlanPerson, fundingPicks } from "./plan";

const DAY = 86_400_000;
const $ = (d: number) => BigInt(d) * 1_000_000n;
const NOW = Date.UTC(2026, 11, 10, 12); // Thu Dec 10 2026, noon UTC
const fmt = (a: bigint) => `$${a / 1_000_000n}`;

// Alex: $1,000 weekly, last payday 2 days ago, $1,000 waiting. Sam: $2,000 every two weeks, next in 6 days.
const alex: PlanPerson = { name: "Alex", address: "a", amount: $(1000), periodMs: 7 * DAY, start: NOW - 9 * DAY, owed: $(1000) };
const sam: PlanPerson = { name: "Sam", address: "s", amount: $(2000), periodMs: 14 * DAY, start: NOW - 8 * DAY, owed: 0n };

describe("plan.paydaysOf", () => {
  it("lists period ends after `from` up to `to`", () => {
    expect(paydaysOf(alex, NOW, NOW + 14 * DAY)).toEqual([NOW + 5 * DAY, NOW + 12 * DAY]);
  });
  it("a future start pays first one period after it", () => {
    expect(paydaysOf({ ...alex, start: NOW + DAY }, NOW, NOW + 9 * DAY)).toEqual([NOW + 8 * DAY]);
  });
  it("stops at the end date", () => {
    expect(paydaysOf({ ...alex, end: NOW + 6 * DAY }, NOW, NOW + 30 * DAY)).toEqual([NOW + 5 * DAY]);
  });
});

describe("plan.upcoming: the next paydays, pay + 0.5% fee, balance after each", () => {
  it("keeps what's owed by each payday, with Alex's pay held at 5% for Sam (listed after him)", () => {
    // Day 5: Alex owed $2,000 (+0.5%) = 2,010 held. Day 6: Sam's $2,000 (+0.5%) on top of Alex's $2,000 at 5% = 4,110.
    // Day 12: Sam 2,010 + Alex 3,000 at 5% = 5,160. Day 19: Sam 2,010 + Alex 4,000 at 5% = 6,210.
    const u = upcoming([alex, sam], $(5000), 50, NOW);
    expect(u.map((x) => (x.date - NOW) / DAY)).toEqual([5, 6, 12, 19]);
    expect(u.map((x) => x.due)).toEqual([$(1005), $(2010), $(1005), $(1005)]);
    expect(u.map((x) => x.balanceAfter)).toEqual([$(2990), $(890), -$(160), -$(1210)]);
    expect(u.map((x) => x.covered)).toEqual([true, true, false, false]);
  });
  it("people paid the same day share one row", () => {
    const u = upcoming([alex, { ...alex, name: "Priya", address: "p", owed: 0n }], $(10_000), 0, NOW, 1);
    expect(u[0].people).toEqual(["Alex", "Priya"]);
    expect(u[0].pay).toBe($(2000));
  });
  it("owed now includes its fee", () => expect(readyNowNeed([alex], 50)).toBe($(1005)));
});

describe("plan.coversDays: the 30-day warning", () => {
  it("true when the balance covers 30 days, false when a new person pushes it under", () => {
    // 30 days: Alex owed 1,005 + 4 paydays × 1,005 = 5,025.
    expect(coversDays([alex], $(5025), 50, NOW)).toBe(true);
    expect(coversDays([alex, sam], $(5025), 50, NOW)).toBe(false);
  });
});

describe("plan.todos", () => {
  it("asks for funds for what's ready now first", () => {
    expect(todos([alex], $(500), 50, NOW, fmt)[0]).toEqual({ id: "fundOwed", text: "Add funds: $505 more so everyone can collect what's ready" });
  });
  it("names the shortfall and the date it runs out", () => {
    expect(todos([alex, sam], $(5000), 50, NOW, fmt)[0].text).toMatch(/^Add funds: short \$160 by Dec 2[23]$/);
  });
  it("no team members yet: add one (and fund an empty balance)", () => {
    expect(todos([], 0n, 50, NOW, fmt).map((t) => t.id)).toEqual(["fund", "add"]);
  });
  it("all covered: nothing to do", () => expect(todos([alex], $(100_000), 50, NOW, fmt)).toEqual([]));
});

describe("plan.checklist", () => {
  it("marks each first-run step", () => {
    const c = checklist({ connected: true, hasPayroll: true, hasMember: false, funded: false });
    expect(c.map((s) => [s.id, s.done])).toEqual([["connect", true], ["create", true], ["add", false], ["fund", false]]);
  });
});

describe("how much is enough (funding picks)", () => {
  const D = 86_400_000;
  const now = Date.UTC(2026, 11, 10, 12);
  const $ = (n: number) => BigInt(Math.round(n * 1_000_000));
  it("offers ready-now, next payday and 30 days, each with the 0.5% fee, minus the balance", () => {
    // $1,000 weekly, $1,000 ready now, next payday in 2 days: 30 days holds 5 paydays (2, 9, 16, 23, 30).
    const people = [{ address: "a", amount: $(1000), periodMs: 7 * D, start: now - 12 * D, owed: $(1000) }];
    const picks = fundingPicks(people, $(500), 50, now);
    expect(picks.map((p) => p.id)).toEqual(["now", "next", "month"]);
    expect(picks[0].amount).toBe($(505)); // 1,005 - 500
    expect(picks[1].amount).toBe($(1510)); // 2,010 - 500
    expect(picks[2].amount).toBe($(6030) - $(500)); // (1 + 5) x 1,005 - 500
  });
  it("offers nothing when the balance already covers 30 days", () => {
    const people = [{ address: "a", amount: $(100), periodMs: 7 * D, start: now - 1 * D, owed: 0n }];
    expect(fundingPicks(people, $(10_000), 50, now)).toEqual([]);
  });
  it("skips ready-now when nothing is owed, and repeats no amount", () => {
    const people = [{ address: "a", amount: $(100), periodMs: 30 * D, start: now - 1 * D, owed: 0n }];
    const picks = fundingPicks(people, 0n, 50, now);
    expect(picks.map((p) => p.id)).toEqual(["next"]); // the 30-day amount is the same payday
    expect(picks[0].amount).toBe($(100.5));
  });
});

// The devnet bot (run 05): the screen said "Covered" and the members' table
// said "Ready to collect", yet Priya (third in the payroll) was told her pay was
// waiting for funds. The contract keeps pay owed to people listed earlier at the
// 5% fee cap; the plan counted 0.5%.
describe("what the balance must hold so everyone can collect (the contract's seniority hold)", () => {
  const PERIOD = 7 * DAY;
  const T = 1_800_000_000_000;
  const $ = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;
  const owing = (amount: bigint, periods: number): { plan: PlanPerson; chain: Payee } => ({
    plan: { address: "x", amount, periodMs: PERIOD, start: T - periods * PERIOD - 1, owed: amount * BigInt(periods) },
    chain: { address: "x", amount, period: PERIOD, start: T - periods * PERIOD - 1, claimed: 0n, end: null },
  });
  const team = [owing($(1999.98), 1), owing($(250_000), 1), owing(740_000n, 1), owing(0n, 0), owing($(42), 2)];
  const plan = team.map((t) => t.plan);
  const chain = team.map((t) => t.chain);
  const canCollect = (i: number, balance: bigint) => !claimable(chain, i, balance, 50, T, T + UPPER_MS).short;

  it("run 05's balance ($253,346.16) is not enough for Priya, and the plan now says so", () => {
    const balance = $(253_346.16);
    expect(canCollect(2, balance)).toBe(false);
    expect(needToCollect(plan, 2, 50)).toBeGreaterThan(balance);
    expect(readyNowNeed(plan, 50)).toBeGreaterThan(balance);
  });
  it("matches the contract: at readyNowNeed everyone can collect; one unit less, someone can't", () => {
    const need = readyNowNeed(plan, 50);
    for (const i of [0, 1, 2, 4]) expect(canCollect(i, need)).toBe(true);
    expect([0, 1, 2, 4].some((i) => !canCollect(i, need - 1n))).toBe(true);
  });
  it("each person's own need is exactly where the contract lets them collect", () => {
    for (const i of [0, 1, 2, 4]) {
      const n = needToCollect(plan, i, 50);
      expect(canCollect(i, n)).toBe(true);
      expect(canCollect(i, n - 1n)).toBe(false);
    }
  });
});

// "Through the next payday" said $2,010 and the strip
// said Covered, but one minute after that payday the contract needed $2,055
// for Sam (listed second): his $1,005 plus Alex's $1,000 held at 5%. The same
// shortfall one payday later. Every forward number now uses needAt.
describe("forward numbers hold what the contract holds after a payday", () => {
  const T = 1_800_000_000_000;
  const W = 7 * DAY;
  const $ = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;
  // Alex (listed first) and Sam: $1,000 weekly each, nothing owed, next payday in 2 days.
  const chain: Payee[] = [
    { address: "alex", amount: $(1000), period: W, start: T - 5 * DAY, claimed: 0n, end: null },
    { address: "sam", amount: $(1000), period: W, start: T - 5 * DAY, claimed: 0n, end: null },
  ];
  const plan: PlanPerson[] = chain.map((p) => ({ address: p.address, amount: p.amount, periodMs: p.period, start: p.start, owed: chainOwed(p, T) }));
  const payday = T + 2 * DAY;
  const samCan = (balance: bigint, at = payday + 60_000) => !claimable(chain, 1, balance, 50, at, at + UPPER_MS).short;

  it("'Through the next payday' is $2,055, and with exactly that Sam collects in full one minute after payday", () => {
    const next = fundingPicks(plan, 0n, 50, T).find((p) => p.id === "next")!;
    expect(next.amount).toBe($(2055));
    expect(samCan(next.amount)).toBe(true);
    expect(samCan(next.amount - 1n)).toBe(false);
  });
  it("the strip says Short, not Covered, with the old $2,010", () => {
    const u = upcoming(plan, $(2010), 50, T, 1)[0];
    expect(samCan($(2010))).toBe(false);
    expect(u.covered).toBe(false);
    expect(-u.balanceAfter).toBe($(45));
  });
  it("covered at $2,055 (and the 30-day tile and pick agree with the contract)", () => {
    expect(upcoming(plan, $(2055), 50, T, 1)[0].covered).toBe(true);
    const month = fundingPicks(plan, 0n, 50, T).find((p) => p.id === "month")!.amount;
    expect(coversDays(plan, month, 50, T)).toBe(true);
    expect(coversDays(plan, month - 1n, 50, T)).toBe(false);
    // Last payday in the window is day 30 (2, 9, 16, 23, 30): Sam collecting first there needs Alex's 5 weeks at 5%.
    expect(month).toBe($(5000) + protocolFee($(5000), 50) + $(5000) + protocolFee($(5000), 500));
  });
  it("an earlier person's payday inside the claim's 10-minute upper bound is held too", () => {
    // Alex is paid 1 minute, then 9 minutes, after Sam: the contract counts Alex's new week when Sam collects at Sam's payday.
    for (const after of [60_000, 9 * 60_000]) {
      const late: Payee[] = [{ ...chain[0], start: chain[0].start + after }, chain[1]];
      const p2 = late.map((p) => ({ address: p.address, amount: p.amount, periodMs: p.period, start: p.start, owed: chainOwed(p, T) }));
      const need = needAt(p2, 50, T, payday);
      expect(claimable(late, 1, need, 50, payday, payday + UPPER_MS).short).toBe(false);
      expect(claimable(late, 1, need - 1n, 50, payday, payday + UPPER_MS).short).toBe(true);
    }
  });
  it("the hold reaches as far as a claim's window does (the clock less 20 s to the clock + 10 minutes)", () => {
    expect(UPPER_MS).toBe(600_000);
    expect(HOLD_AHEAD_MS).toBe(20_000 + UPPER_MS);
  });
});

// Random teams against the contract mirror: whenever the plan says the balance
// covers a moment t, every claim up to t, by anyone, in any order, at any time,
// is paid in full. Run with many seeds; a failure prints the seed.
describe("needAt against the contract's claimable(), random teams and collect orders", () => {
  const T = 1_800_000_000_000;
  const PERIODS = [7 * DAY, 14 * DAY, 30 * DAY];
  const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
  const team = (r: () => number): Payee[] =>
    Array.from({ length: 2 + Math.floor(r() * 6) }, (_, i) => {
      const period = PERIODS[Math.floor(r() * 3)];
      const start = T - Math.floor(r() * 50 * DAY) + Math.floor(r() * 12 * DAY);
      const amount = BigInt(50_000 + Math.floor(r() * 3_000_000_000));
      const done = start < T ? Math.floor((T - start) / period) : 0;
      const claimed = BigInt(Math.floor(r() * (done + 1))) * amount;
      const end = r() < 0.15 ? T + Math.floor(r() * 20 * DAY) : null;
      return { address: `p${i}`, amount, period, start, claimed, end };
    });
  const toPlan = (c: Payee[]): PlanPerson[] => c.map((p) => ({ address: p.address, amount: p.amount, periodMs: p.period, start: p.start, end: p.end ?? undefined, owed: chainOwed(p, T) }));

  it("200 teams: at the plan's own amounts nobody is ever short", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const chain = team(r);
      const plan = toPlan(chain);
      const rows = upcoming(plan, 0n, 50, T, 6);
      const horizons = [T, ...rows.map((x) => x.date), T + 30 * DAY];
      for (const t of horizons) {
        // The end of t's day in the plan (people paid the same day): use the latest payday that day.
        const tEnd = rows.filter((x) => new Date(x.date).toDateString() === new Date(t).toDateString()).length
          ? Math.max(t, ...plan.flatMap((p) => paydaysOf(p, T, t + DAY)).filter((d) => new Date(d).toDateString() === new Date(t).toDateString()))
          : t;
        let balance = needAt(plan, 50, T, tEnd);
        const live = chain.map((p) => ({ ...p }));
        // Random collects at random times in [T, tEnd + 20 s], by random people, ending with everyone at tEnd.
        const times = Array.from({ length: 6 }, () => T + Math.floor(r() * (tEnd - T + 20_000))).sort((a, b) => a - b);
        const events = [...times.map((c) => ({ c, who: Math.floor(r() * live.length) })), ...live.map((_, who) => ({ c: tEnd, who })).sort(() => r() - 0.5)];
        for (const { c, who } of events) {
          const q = claimable(live, who, balance, 50, c, c + UPPER_MS);
          if (q.short) throw new Error(`seed ${seed}: person ${who} short at T+${(c - T) / DAY}d (horizon T+${(tEnd - T) / DAY}d)`);
          live[who].claimed += q.amount;
          balance -= q.amount + q.fee;
        }
      }
    }
  });
});

// The contract allows any pay period above zero. Walking every payday made a
// payroll with a 1 ms period (3.5 × 10¹⁰ paydays in Upcoming's 400 days) freeze
// the page, and a 1-hour one slow. Paydays are now counted, not listed; these
// check the count against the walk it replaced, on random people and teams.
describe("paydays counted, not walked", () => {
  /** The walk this replaced, kept here as the reference. */
  function walked(p: PlanPerson, from: number, to: number): number[] {
    const out: number[] = [];
    if (p.periodMs <= 0) return out;
    let k = from < p.start ? 1 : Math.floor((from - p.start) / p.periodMs) + 1;
    for (let t = p.start + k * p.periodMs; t <= to; t = p.start + ++k * p.periodMs) {
      if (p.end !== undefined && t > p.end) break;
      if (t > from) out.push(t);
    }
    return out;
  }
  /** Upcoming as it was, over the walk (people listed once per day, as now). */
  function upcomingWalked(people: PlanPerson[], balance: bigint, feeBps: number, now: number, count: number) {
    const days = new Map<string, { date: number; last: number; pay: bigint; fee: bigint; people: Set<string> }>();
    for (const p of people)
      for (const t of walked(p, now, now + 400 * DAY)) {
        const k = new Date(t).toDateString();
        const d = days.get(k) ?? { date: t, last: t, pay: 0n, fee: 0n, people: new Set<string>() };
        d.date = Math.min(d.date, t);
        d.last = Math.max(d.last, t);
        d.pay += p.amount;
        d.fee += protocolFee(p.amount, feeBps);
        d.people.add(p.name || p.address);
        days.set(k, d);
      }
    return [...days.values()]
      .sort((a, b) => a.date - b.date)
      .slice(0, count)
      .map(({ last, people: who, ...d }) => ({ ...d, people: [...who].sort(), balanceAfter: balance - needAtWalked(people, feeBps, now, last) }));
  }
  /** needAt with owedAt over the walk. */
  function needAtWalked(people: PlanPerson[], feeBps: number, now: number, t: number): bigint {
    const owedBy = (ps: PlanPerson[], at: number) => ps.map((p) => ({ ...p, owed: p.owed + p.amount * BigInt(walked(p, now, at).length) }));
    let most = 0n;
    owedBy(people, t).forEach((p, i) => {
      if (p.owed === 0n) return;
      let need = p.owed + protocolFee(p.owed, feeBps);
      for (const q of owedBy(people.slice(0, i), t + HOLD_AHEAD_MS)) need += q.owed + protocolFee(q.owed, 500);
      if (need > most) most = need;
    });
    return most;
  }
  const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
  const T = 1_800_000_000_000;
  const PERIODS = [60_000, 47 * 60_000, 3_600_000, 5 * 3_600_000, DAY, 7 * DAY, 14 * DAY, 30 * DAY];
  const person = (r: () => number, i: number, periods = PERIODS): PlanPerson => {
    const periodMs = periods[Math.floor(r() * periods.length)];
    const start = T - Math.floor(r() * 60 * DAY) + Math.floor(r() * 20 * DAY);
    const end = r() < 0.3 ? start + Math.floor(r() * 90 * DAY) : undefined;
    return { address: `p${i}`, amount: BigInt(1 + Math.floor(r() * 5_000_000_000)), periodMs, start, end, owed: BigInt(Math.floor(r() * 3)) * 1_000_000n };
  };

  it("paydayCount and paydaysOf match the walk, edge to edge", () => {
    const r = rng(7);
    for (let n = 0; n < 4_000; n++) {
      const p = person(r, n);
      const from = T - Math.floor(r() * 70 * DAY) + Math.floor(r() * 40 * DAY);
      // Windows of all sizes, and ones that end exactly on a payday or a stop.
      const to = [from + Math.floor(r() * 3 * DAY), from + Math.floor(r() * 60 * DAY), p.start + Math.floor(r() * 20) * p.periodMs, p.end ?? from][n % 4];
      const want = walked(p, from, to);
      expect(paydayCount(p, from, to), `case ${n}`).toBe(want.length);
      expect(paydaysOf(p, from, to)).toEqual(want.slice(0, 1_000));
      expect(paydaysOf(p, from, to, 2)).toEqual(want.slice(0, 2));
    }
  });

  it("owedAt, needAt and Upcoming are exactly what the walk gave, on 300 random teams", () => {
    const r = rng(11);
    for (let seed = 0; seed < 300; seed++) {
      // Periods from 47 minutes up (the walk over 400 days of 1-minute paydays is the slow part being replaced).
      const people = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, i) => person(r, i, PERIODS.slice(1)));
      const now = T + Math.floor(r() * DAY);
      const t = now + Math.floor(r() * 40 * DAY);
      expect(owedAt(people, now, t).map((p) => p.owed), `seed ${seed}`).toEqual(people.map((p) => p.owed + p.amount * BigInt(walked(p, now, t).length)));
      expect(needAt(people, 50, now, t), `seed ${seed}`).toBe(needAtWalked(people, 50, now, t));
      const balance = BigInt(Math.floor(r() * 20_000_000_000));
      const got = upcoming(people, balance, 50, now, 6).map(({ date, pay, fee, balanceAfter, people: who }) => ({ date, pay, fee, balanceAfter, people: [...who].sort() }));
      expect(got, `seed ${seed}`).toEqual(upcomingWalked(people, balance, 50, now, 6));
    }
  });

  it("a 1 ms period and a 1-hour period on a 30-person team: every number in a moment", () => {
    const team: PlanPerson[] = Array.from({ length: 30 }, (_, i) => ({ address: `p${i}`, amount: 1_000_000n, periodMs: i === 0 ? 1 : 3_600_000, start: T - 10 * DAY, owed: 0n }));
    const started = performance.now();
    const rows = upcoming(team, 10n ** 12n, 50, T, 12);
    const month = needAt(team, 50, T, T + 30 * DAY);
    const covers = coversDays(team, 10n ** 12n, 50, T);
    const picks = fundingPicks(team, 0n, 50, T);
    todos(team, 0n, 50, T, fmt);
    expect(performance.now() - started).toBeLessThan(2_000);
    // The 1 ms person earns 1 a millisecond: 30 days is 2,592,000,000 paydays.
    expect(owedAt([team[0]], T, T + 30 * DAY)[0].owed).toBe(2_592_000_000n * 1_000_000n);
    expect(paydayCount(team[0], T, T + 400 * DAY)).toBe(400 * DAY);
    expect(paydaysOf(team[0], T, T + 400 * DAY)).toHaveLength(1_000);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].pay).toBeGreaterThan(0n);
    expect(month).toBeGreaterThan(0n);
    expect(covers).toBe(false);
    expect(picks.length).toBeGreaterThan(0);
  });
});

// Hand test 12-11: "Covers the next 30 days" showed on a payroll with nobody scheduled.
describe("balanceLine: the Balance tile's line", () => {
  const base = { feeBps: 50, feeKnown: true, now: NOW };
  it("nobody scheduled and nothing owed: Nothing due (even before the fee is read)", () => {
    expect(balanceLine({ ...base, people: [], balance: $(200), nextPayday: false, owed: 0n })).toBe("Nothing due");
    expect(balanceLine({ ...base, feeKnown: false, people: [], balance: 0n, nextPayday: false, owed: 0n })).toBe("Nothing due");
  });
  it("someone scheduled: covers, or not", () => {
    const steady = { ...alex, owed: 0n, start: NOW };
    expect(balanceLine({ ...base, people: [steady], balance: $(100_000), nextPayday: true, owed: 0n })).toBe("Covers the next 30 days");
    expect(balanceLine({ ...base, people: [steady], balance: $(10), nextPayday: true, owed: 0n })).toBe("Less than 30 days of pay");
  });
  it("pay stopped but still owed: still a coverage question", () => {
    expect(balanceLine({ ...base, people: [{ ...alex, end: NOW - DAY }], balance: $(10), nextPayday: false, owed: $(1000) })).toBe("Less than 30 days of pay");
  });
});

// Saturday plan A: each "Your payrolls" card says the next payday, who is still paid, and whether it needs funds.
describe("cardFacts / peopleLine: a Your payrolls card", () => {
  const fee = { bps: 50, known: true };
  const steady = { ...alex, owed: 0n, start: NOW - DAY };
  it("covered: next payday, people, no flag", () => {
    const f = cardFacts([steady], $(100_000), fee, NOW);
    expect(f.next).toBeGreaterThan(NOW);
    expect(f).toMatchObject({ stillPaid: 1, needsFunds: false, nothingDue: false });
  });
  it("short for the next payday, or for what's ready now: Needs funds", () => {
    expect(cardFacts([steady], $(10), fee, NOW).needsFunds).toBe(true);
    expect(cardFacts([{ ...alex, end: NOW - DAY }], $(10), fee, NOW).needsFunds).toBe(true); // stopped, still owed $1,000
  });
  it("never flags before the fee is read", () => {
    expect(cardFacts([steady], $(10), { bps: 500, known: false }, NOW).needsFunds).toBe(false);
  });
  it("nobody scheduled: Nothing due, no flag", () => {
    expect(cardFacts([], $(0), fee, NOW)).toEqual({ next: null, stillPaid: 0, needsFunds: false, nothingDue: true });
  });
  it("peopleLine", () => {
    expect(peopleLine(0, 0)).toBe("No one yet");
    expect(peopleLine(1, 1)).toBe("1 person");
    expect(peopleLine(3, 4)).toBe("3 people (1 stopped)");
  });
});
