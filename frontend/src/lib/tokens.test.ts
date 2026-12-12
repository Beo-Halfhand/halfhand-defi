import { describe, expect, it } from "vitest";

import { claimable, UPPER_MS, type Payee } from "payday-off-chain";

import { needAt, todos, type PlanPerson } from "./plan";
import { money, moneyUp, parseMoney, plainUnitsUp, tokenByUnit, type Token } from "./tokens";

const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "x", decimals: 6, dollars: true, ticker: "pdUSD" };
const ADA: Token = { id: "ada", label: "ADA", blurb: "", unit: "lovelace", decimals: 6, dollars: false, ticker: "ADA" };

describe("moneyUp: amounts someone must add round up to the cent", () => {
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
    for (const i of [0, 1]) expect(claimable(chain, i, added, 50, T, T + UPPER_MS).short).toBe(false);
  });
});


// A payroll in a token the app doesn't know (decimals 0) crashed the Payroll
// screen: the amount check built the pattern \d{1,0}, which throws. And the
// "how much" picks assumed 6 decimals for every token.
describe("tokens with 0, 2 and 6 decimals", () => {
  const OTHER = tokenByUnit("ff".repeat(28) + "4f54484552");
  const CENTS: Token = { id: "usdcx", label: "Cents dollar", blurb: "", unit: "c", decimals: 2, dollars: true, ticker: "pdUSD" };
  it("a token the app doesn't know has 0 decimals and takes whole numbers", () => {
    expect(OTHER.decimals).toBe(0);
    expect(parseMoney("1200", OTHER)).toBe(1200n);
    expect(parseMoney("12.5", OTHER)).toBeNull();
    expect(parseMoney("0", OTHER)).toBeNull();
    expect(money(1200n, OTHER)).toBe("1,200 units");
  });
  it("dollars with 2 or 6 decimals take cents; ADA takes 6 places", () => {
    expect(parseMoney("62.50", CENTS)).toBe(6250n);
    expect(parseMoney("62.505", CENTS)).toBeNull();
    expect(parseMoney("62.50", USD)).toBe(62_500_000n);
    expect(parseMoney("1.123456", ADA)).toBe(1_123_456n);
    expect(parseMoney("1.1234567", ADA)).toBeNull();
  });
  it("a pick fills the box with the amount in the token's own decimals, rounded up", () => {
    expect(plainUnitsUp(1200n, OTHER)).toBe("1200");
    expect(plainUnitsUp(6251n, CENTS)).toBe("62.51");
    expect(plainUnitsUp(62_500_001n, USD)).toBe("62.51");
    expect(plainUnitsUp(62_500_000n, USD)).toBe("62.50");
    expect(plainUnitsUp(1_000_001n, ADA)).toBe("2");
    // What the box says is at least the pick, read back the same way.
    for (const [units, t] of [[1200n, OTHER], [6251n, CENTS], [62_500_001n, USD], [1_000_001n, ADA]] as const) expect(parseMoney(plainUnitsUp(units, t), t)! >= units).toBe(true);
  });
});
