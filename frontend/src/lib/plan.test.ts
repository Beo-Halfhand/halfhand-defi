import { describe, expect, it } from "vitest";

import { checklist, coversDays, owedNowWithFee, paydaysOf, todos, upcoming, type PlanPerson } from "./plan";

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
  it("owed now includes its fee", () => expect(owedNowWithFee([alex], 50)).toBe($(1005)));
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
