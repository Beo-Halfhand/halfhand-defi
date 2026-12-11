import { describe, expect, it } from "vitest";

import { claimable, type Payee } from "payday-off-chain";

import { needAt, todos, type PlanPerson } from "./plan";
import { money, moneyUp, parseMoney, type Token } from "./tokens";

const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "x", decimals: 6, dollars: true };
const ADA: Token = { id: "ada", label: "ADA", blurb: "", unit: "lovelace", decimals: 6, dollars: false };

describe("moneyUp: amounts someone must add round up to the cent (review L1)", () => {
  it("a part-cent rounds up; whole cents stay", () => {
    expect(money(10_438_500n, USD)).toBe("$10.43");
    expect(moneyUp(10_438_500n, USD)).toBe("$10.44");
    expect(moneyUp(10_430_000n, USD)).toBe("$10.43");
    expect(moneyUp(1n, USD)).toBe("$0.01");
    expect(moneyUp(0n, USD)).toBe("$0.00");
  });
  it("a shortfall shown negative rounds away from zero", () => expect(moneyUp(-25_004_000n, USD)).toBe("-$25.01"));
  it("ADA shows every digit already, so nothing changes", () => expect(moneyUp(1_234_567n, ADA)).toBe(money(1_234_567n, ADA)));

  it("the review's case: owed $0.37 (first) and $10.00; adding exactly the to-do's amount lets both collect", () => {
    const T = 1_800_000_000_000;
    const W = 7 * 86_400_000;
    const chain: Payee[] = [
      { address: "a", amount: 370_000n, period: W, start: T - W - 1, claimed: 0n, end: null },
      { address: "b", amount: 10_000_000n, period: W, start: T - W - 1, claimed: 0n, end: null },
    ];
    const plan: PlanPerson[] = chain.map((p) => ({ address: p.address, amount: p.amount, periodMs: p.period, start: p.start, owed: p.amount }));
    expect(needAt(plan, 50, T, T)).toBe(10_438_500n);
    const todo = todos(plan, 0n, 50, T, (a) => moneyUp(a, USD))[0].text;
    expect(todo).toBe("Add funds: $10.44 more so everyone can collect what's ready");
    const added = parseMoney(todo.match(/\$([0-9.,]+)/)![1], USD)!;
    for (const i of [0, 1]) expect(claimable(chain, i, added, 50, T, T + 120_000).short).toBe(false);
  });
});
