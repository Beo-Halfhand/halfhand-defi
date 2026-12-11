import { describe, expect, it } from "vitest";

import { claimable, type Payee } from "payday-off-chain";

import { checklist, coversDays, needToCollect, readyNowNeed, paydaysOf, todos, upcoming, type PlanPerson, fundingPicks } from "./plan";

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
  it("reserves what's owed now first, then each payday in order", () => {
    // Owed now: $1,000 + $5 fee. Then Alex $1,005 (day 5), Sam $2,010 (day 6), Alex (12), Alex (19).
    const u = upcoming([alex, sam], $(5000), 50, NOW);
    expect(u.map((x) => (x.date - NOW) / DAY)).toEqual([5, 6, 12, 19]);
    expect(u.map((x) => x.due)).toEqual([$(1005), $(2010), $(1005), $(1005)]);
    expect(u.map((x) => x.balanceAfter)).toEqual([$(2990), $(980), -$(25), -$(1030)]);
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
    expect(todos([alex, sam], $(5000), 50, NOW, fmt)[0].text).toMatch(/^Add funds: short \$25 by Dec 2[23]$/);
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
  const canCollect = (i: number, balance: bigint) => !claimable(chain, i, balance, 50, T, T + 120_000).short;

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
