import { describe, expect, it } from "vitest";

import { classify } from "./activity";
import { memberPaydays, rrule, topUpReminders } from "./ics";
import { periodRange, toCsv, toJson, yearToDate, type Activity } from "./records";
import type { Token } from "./tokens";

const DAY = 86_400_000;
const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "pd", decimals: 6, dollars: true };
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;
const NOW = Date.UTC(2026, 11, 10, 12);

const act = (over: Partial<Activity>): Activity => ({
  kind: "collected", label: "Collected pay", time: NOW, member: "addr_test1alex", memberName: "Alex Rivera",
  amount: $(100), fee: $(0.5), token: USD, payrollName: "Northwind Studio", txHash: "ab".repeat(32), ...over,
});

describe("records: CSV and JSON exports", () => {
  it("CSV has a header and one plain row per record, with the receipt link", () => {
    const csv = toCsv([act({})]);
    const [head, row] = csv.trim().split("\r\n");
    expect(head).toBe("date,type,what,payroll,member,memberWallet,amount,fee,currency,transaction,receipt");
    expect(row).toBe(`2026-12-10,Pay collected,Collected pay,Northwind Studio,Alex Rivera,addr_test1alex,100.00,0.50,USD,${"ab".repeat(32)},https://preprod.cardanoscan.io/transaction/${"ab".repeat(32)}`);
  });
  it("quotes commas and quotes, and a typed name can't start a formula", () => {
    const row = toCsv([act({ memberName: '=HYPERLINK("x")', payrollName: "North, Inc" })]).trim().split("\r\n")[1];
    expect(row).toContain(`"North, Inc"`);
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it("JSON carries the same records", () => {
    const j = JSON.parse(toJson([act({})]));
    expect(j.records[0]).toMatchObject({ date: "2026-12-10", amount: "100.00", fee: "0.50", member: "Alex Rivera" });
  });
  it("year to date: collected pay this year per member, largest first", () => {
    const ytd = yearToDate([
      act({}), act({ amount: $(50) }), act({ member: "addr_test1sam", memberName: "Sam Chen", amount: $(400) }),
      act({ kind: "funding", member: null, amount: $(9000) }), act({ time: Date.UTC(2025, 5, 1) }),
    ], NOW);
    expect(ytd.map((y) => [y.name, y.total])).toEqual([["Sam Chen", $(400)], ["Alex Rivera", $(150)]]);
  });
});

describe("ics: calendar files", () => {
  it("weekly, every two weeks, every 30 days", () => {
    expect(rrule(7 * DAY)).toBe("RRULE:FREQ=WEEKLY;INTERVAL=1");
    expect(rrule(14 * DAY)).toBe("RRULE:FREQ=WEEKLY;INTERVAL=2");
    expect(rrule(30 * DAY)).toBe("RRULE:FREQ=DAILY;INTERVAL=30");
  });
  it("a member's paydays repeat from the next one, CRLF lines, escaped text", () => {
    const ics = memberPaydays({ nextPayday: new Date(2026, 11, 16).getTime(), periodMs: 7 * DAY, amountText: "$1,200.00", payrollName: "Northwind Studio", appUrl: "https://payday.example", now: NOW });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261216\r\n");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1\r\n");
    expect(ics).toContain("SUMMARY:PayDay: $1\\,200.00 ready to collect");
    expect(ics.split("\r\n").every((l) => l.length <= 75)).toBe(true);
  });
  it("team reminders land the day before each payday", () => {
    const ics = topUpReminders([{ date: new Date(2026, 11, 16).getTime(), dueText: "$1,005.00" }], { payrollName: "Northwind Studio", appUrl: "https://payday.example", now: NOW });
    expect(ics).toContain("DTSTART;VALUE=DATE:20261215");
    expect(ics).toContain("SUMMARY:Top up PayDay before Wed\\, Dec 16");
  });
});

describe("activity.classify: what a payroll transaction did", () => {
  const payee = (address: string, claimed = 0n, end: number | null = null) => ({ address, amount: $(100), start: 0, period: 7 * DAY, claimed, end });
  const datum = (payees: ReturnType<typeof payee>[]) => ({ team: { members: ["k"], threshold: 1 }, unit: { policy: "", name: "" }, payees });
  const side = (payees: ReturnType<typeof payee>[], units: bigint) => ({ datum: datum(payees), units });
  const names = (a: string) => ({ a1: "Alex Rivera" })[a] ?? null;

  it("funding: more in, same people", () => {
    expect(classify(side([payee("a1")], $(10)), side([payee("a1")], $(510)), names)).toEqual([expect.objectContaining({ kind: "funding", amount: $(500) })]);
  });
  it("collected: claimed went up; the fee is what left besides the pay", () => {
    const r = classify(side([payee("a1")], $(1000)), side([payee("a1", $(100))], $(899.5)), names);
    expect(r).toEqual([expect.objectContaining({ kind: "collected", member: "a1", memberName: "Alex Rivera", amount: $(100), fee: $(0.5) })]);
  });
  it("changes: added, stopped, removed, set up, moved out", () => {
    expect(classify(side([], 0n), side([payee("a1")], 0n), names)[0]).toMatchObject({ kind: "change", label: "Added Alex Rivera" });
    expect(classify(side([payee("a1")], 0n), side([payee("a1", 0n, 5)], 0n), names)[0]).toMatchObject({ kind: "change", label: "Stopped pay for Alex Rivera" });
    expect(classify(side([payee("zz")], 0n), side([], 0n), names)[0]).toMatchObject({ kind: "change", label: "Removed a team member" });
    expect(classify(null, side([], 0n), names)[0]).toMatchObject({ kind: "change", label: "Set up payroll" });
    expect(classify(side([], $(50)), side([], $(20)), names)[0]).toMatchObject({ kind: "change", label: "Moved money out", amount: $(30) });
  });
});

describe("periods for month end and year end", () => {
  const now = new Date(2026, 0, 15, 10); // Jan 15, 2026, local
  it("last month and last year cross the year boundary", () => {
    expect(periodRange("last-month", now)).toEqual([new Date(2025, 11, 1).getTime(), new Date(2026, 0, 1).getTime()]);
    expect(periodRange("last-year", now)).toEqual([new Date(2025, 0, 1).getTime(), new Date(2026, 0, 1).getTime()]);
  });
  it("this month and this year end at the next one's start; all time is everything", () => {
    expect(periodRange("this-month", now)).toEqual([new Date(2026, 0, 1).getTime(), new Date(2026, 1, 1).getTime()]);
    expect(periodRange("this-year", now)).toEqual([new Date(2026, 0, 1).getTime(), new Date(2027, 0, 1).getTime()]);
    expect(periodRange("all", now)).toEqual([-Infinity, Infinity]);
  });
});
