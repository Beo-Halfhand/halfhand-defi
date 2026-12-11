import { describe, expect, it } from "vitest";

import {
  ADDED_LATER_NOTE,
  addDays,
  earliestStart,
  earnedSoFar,
  MAX_BACK_DAYS,
  setupPeopleError,
  setupStartError,
  toPayees,
  totalEarnedSoFar,
  type NewPerson,
} from "./backpay";
import { dayStart } from "./schedule";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n; // 6 decimals, like pdUSD
const NOW = new Date("2026-12-10T14:00:00").getTime(); // a Thursday afternoon, local time
const ADDR = "addr_test1vpm2zlqj44h34w5d30p2zques0y0p2am2tfd53r0pm7mvgcul7ntr";
const ADDR2 = "addr_test1vz9xd04na2eycxrhsjldy6l7fhm060z52vyc3rssnrs609gl9lr8p";

const person = (over: Partial<NewPerson> = {}): NewPerson => ({
  name: "Mary Okafor",
  address: ADDR,
  amount: $(100),
  periodMs: WEEK,
  start: dayStart("2026-12-02"), // 8 days back
  ...over,
});

describe("back pay when a payroll is set up", () => {
  it("someone who started 8 days ago on $100 a week has earned $100, ready now", () => {
    expect(earnedSoFar($(100), WEEK, dayStart("2026-12-02"), NOW)).toBe($(100));
  });

  it("counts whole periods only: 3 days in, nothing yet; 15 days in, two weeks", () => {
    expect(earnedSoFar($(100), WEEK, dayStart("2026-12-07"), NOW)).toBe(0n);
    expect(earnedSoFar($(100), WEEK, dayStart("2026-11-25"), NOW)).toBe($(200));
    expect(earnedSoFar($(100), WEEK, dayStart("2026-12-20"), NOW)).toBe(0n); // starts later
  });

  it("adds up what everyone on the list has earned", () => {
    const people = [person(), person({ address: ADDR2, amount: $(250), periodMs: 14 * DAY, start: dayStart("2026-11-20") })];
    expect(totalEarnedSoFar(people, NOW)).toBe($(100) + $(250));
  });

  it(`allows a start up to ${MAX_BACK_DAYS} days back, and any later date`, () => {
    expect(earliestStart(NOW)).toBe("2026-09-11");
    expect(addDays("2026-12-10", -MAX_BACK_DAYS)).toBe("2026-09-11");
    expect(setupStartError("2026-09-11", NOW)).toBeNull();
    expect(setupStartError("2026-09-10", NOW)).toMatch(/within the last 90 days/);
    expect(setupStartError("2026-12-10", NOW)).toBeNull();
    expect(setupStartError("2027-01-04", NOW)).toBeNull();
    expect(setupStartError("", NOW)).toMatch(/Pick a start date/);
  });

  it("checks the list again before signing: address, duplicates, amount, the 90-day cap, team size", () => {
    expect(setupPeopleError([person()], NOW)).toBeNull();
    expect(setupPeopleError([person({ address: "addr1qxyz" })], NOW)).toMatch(/isn't on the test network/);
    expect(setupPeopleError([person(), person({ name: "Luis" })], NOW)).toMatch(/Luis's wallet is on the list twice/);
    expect(setupPeopleError([person({ amount: 0n })], NOW)).toMatch(/amount above zero/);
    expect(setupPeopleError([person({ start: dayStart("2026-09-10") })], NOW)).toMatch(/more than 90 days back/);
    expect(setupPeopleError(Array.from({ length: 31 }, () => person()), NOW)).toMatch(/at most 30 people/);
  });

  it("goes on chain with nothing claimed and no end", () => {
    expect(toPayees([person()])).toEqual([{ address: ADDR, amount: $(100), start: dayStart("2026-12-02"), period: WEEK, claimed: 0n, end: null }]);
  });

  it("says plainly why people added later start from today", () => {
    expect(ADDED_LATER_NOTE).toBe("People added later start today or later (back pay is only for people listed at setup), so pay already owed to others comes first.");
  });
});
