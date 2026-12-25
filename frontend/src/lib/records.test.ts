import { describe, expect, it } from "vitest";

import { classify } from "./activity";
import { memberPaydays, rrule, topUpReminders } from "./ics";
import { exportName, periodRange, readSince, toCsv, toJson, utcOffset, yearToDate, type Activity } from "./records";
import type { Token } from "./tokens";

const DAY = 86_400_000;
const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "pd", decimals: 6, dollars: true, ticker: "pdUSD" };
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
    expect(head).toBe("date,time,utcOffset,type,what,payroll,member,memberWallet,amount,fee,currency,transaction,receipt");
    const d = new Date(NOW);
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")},${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")},${utcOffset(NOW)}`;
    expect(row).toBe(`${local},Pay collected,Collected pay,Northwind Studio,Alex Rivera,addr_test1alex,100.00,0.50,pdUSD,${"ab".repeat(32)},https://preprod.cardanoscan.io/transaction/${"ab".repeat(32)}`);
  });
  it("quotes commas and quotes, and a typed name can't start a formula", () => {
    const row = toCsv([act({ memberName: '=HYPERLINK("x")', payrollName: "North, Inc" })]).trim().split("\r\n")[1];
    expect(row).toContain(`"North, Inc"`);
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it("JSON carries the same records", () => {
    const j = JSON.parse(toJson([act({})]));
    expect(j.records[0]).toMatchObject({ amount: "100.00", fee: "0.50", member: "Alex Rivera", utcOffset: utcOffset(NOW) });
    expect(j.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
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
    expect(classify(side([], $(50)), side([], $(20)), names, ["a1"])[0]).toMatchObject({ kind: "change", label: "Moved money out to Alex Rivera", amount: $(30) });
    expect(classify(side([], $(50)), side([], $(20)), names, ["addr_test1qzzzzzzzzzzzzzzzzwxyz"])[0]).toMatchObject({ label: "Moved money out to addr_test1…wxyz" });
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

// A collect at 8 PM on Nov 30 (local) showed under November but its CSV date
// said Dec 1 (UTC), and a Dec 31 evening export was named for the next year.
// Dates and names are now local, with the offset in the file. Checked in a
// zone west of UTC (where the evening is already tomorrow in UTC) and one
// east of it (where the early morning is still yesterday in UTC).
describe("exports use the viewer's local time, like the filters", () => {
  const inZone = (zone: string, fn: () => void) => {
    const was = process.env.TZ;
    process.env.TZ = zone;
    try {
      fn();
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  };
  it("unit tests run in Los Angeles time (src/test-setup.ts), not the machine's", () => {
    expect(new Date(Date.UTC(2026, 11, 1, 4)).getDate()).toBe(30); // 4 AM UTC Dec 1 is the evening of Nov 30 there
  });
  for (const [zone, hour] of [["America/Los_Angeles", 20], ["Asia/Kolkata", 2]] as const)
    it(`${zone}: ${hour}:00 on Nov 30 is dated Nov 30 in the CSV and JSON, with its offset`, () =>
      inZone(zone, () => {
        const t = new Date(2026, 10, 30, hour, 0).getTime();
        expect(new Date(t).toISOString().slice(0, 10)).not.toBe("2026-11-30"); // the UTC date would be wrong here
        const [, row] = toCsv([act({ time: t })]).trim().split("\r\n");
        expect(row.startsWith(`2026-11-30,${String(hour).padStart(2, "0")}:00,`)).toBe(true);
        expect(row.split(",")[2].replace(/^'/, "")).toBe(utcOffset(t)); // "+05:30" is written as text ('+05:30), not a formula
        expect(JSON.parse(toJson([act({ time: t })])).records[0].date).toBe("2026-11-30");
        // It's in November's filter too.
        const [from, to] = periodRange("last-month", new Date(2026, 11, 5));
        expect(t >= from && t < to).toBe(true);
      }));
  it("the offset reads like -08:00 / +05:30 and matches the moment", () => {
    for (const t of [new Date(2026, 0, 15).getTime(), new Date(2026, 6, 15).getTime()]) {
      expect(utcOffset(t)).toMatch(/^[+-]\d\d:\d\d$/);
      const [h, m] = utcOffset(t).slice(1).split(":").map(Number);
      expect((utcOffset(t)[0] === "-" ? -1 : 1) * (h * 60 + m) === -new Date(t).getTimezoneOffset()).toBe(true); // === : 0 and -0 alike (UTC)
    }
  });
  it("file names name the period in local time: a Dec 31 evening export of this year is 2026", () => {
    const eve = new Date(2026, 11, 31, 17, 0);
    expect(exportName("this-year", eve)).toBe("payday-history-2026");
    expect(exportName("last-year", eve)).toBe("payday-history-2025");
    expect(exportName("this-month", eve)).toBe("payday-history-2026-12");
    expect(exportName("last-month", new Date(2026, 0, 2, 23, 30))).toBe("payday-history-2025-12");
    expect(exportName("all", eve)).toBe("payday-history-2026-12-31");
  });
});

// History reads only as far back as the screen needs: the period's start, or
// January 1 if earlier (the screen also shows what each person collected this year).
describe("readSince: how far back Payment history reads", () => {
  const mid = new Date(2026, 6, 15, 10); // Jul 15, 2026, local
  const jan = new Date(2026, 0, 2, 9); // Jan 2, 2026, local
  it("all time reads everything", () => expect(readSince("all", mid)).toBeUndefined());
  it("this month and this year read from January 1 (the year's totals)", () => {
    expect(readSince("this-month", mid)).toBe(new Date(2026, 0, 1).getTime());
    expect(readSince("this-year", mid)).toBe(new Date(2026, 0, 1).getTime());
  });
  it("last month in January reads from December 1; last year from its January 1", () => {
    expect(readSince("last-month", jan)).toBe(new Date(2025, 11, 1).getTime());
    expect(readSince("last-year", mid)).toBe(new Date(2025, 0, 1).getTime());
  });
});
