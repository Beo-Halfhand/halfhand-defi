import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { setupPeopleError } from "./backpay";
import { dateFrom, frequencyFrom, importRows, looksLikeRows, MAX_SHOWN, pendingRows, shownErrors, splitCsv, templateCsv } from "./csvImport";
import { approverAddress } from "./payrolls";
import { newRow, rowErrors, rowValid, withAmount, type Row } from "./setupRows";
import { tokenById, type Token } from "./tokens";

const USD: Token = { id: "usdcx", label: "US dollars", blurb: "", unit: "unit", decimals: 6, dollars: true, ticker: "pdUSD" };
const ADA: Token = { id: "ada", label: "ADA", blurb: "", unit: "lovelace", decimals: 6, dollars: false, ticker: "ADA" };
const NOW = new Date("2026-12-11T10:00:00").getTime(); // a Friday morning, local time
/** A distinct, valid test-network address per number. */
const addr = (i: number) => approverAddress(i.toString(16).padStart(56, "0"));
const HEADER = "name,wallet address,amount,how often,start date";
const line = (i: number, over: Partial<{ name: string; address: string; amount: string; freq: string; start: string }> = {}) =>
  [over.name ?? `Person ${i}`, over.address ?? addr(i), over.amount ?? "1200", over.freq ?? "weekly", over.start ?? "2026-12-01"].join(",");
const csv = (...lines: string[]) => lines.join("\n");

const errorsOf = (text: string, existing: Row[] = [], token = USD) => {
  const r = importRows(text, token, existing, NOW);
  if (r.ok) throw new Error(`expected errors, imported ${r.rows.length}`);
  return r.errors;
};
const rowsOf = (text: string, existing: Row[] = [], token = USD) => {
  const r = importRows(text, token, existing, NOW);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.rows;
};

describe("a good file", () => {
  it("imports every row, with name, wallet, amount, schedule and start", () => {
    const rows = rowsOf(csv(HEADER, line(1, { name: "Alex Rivera" }), line(2, { name: "Sam Chen", amount: "2400", freq: "every two weeks", start: "2026-11-20" }), line(3, { name: "Priya Nair", amount: "3000.50", freq: "monthly" })));
    expect(rows.map((r) => [r.name, r.address, r.amount, r.freq, r.start])).toEqual([
      ["Alex Rivera", addr(1), "1200", "weekly", "2026-12-01"],
      ["Sam Chen", addr(2), "2400", "biweekly", "2026-11-20"],
      ["Priya Nair", addr(3), "3000.50", "monthly", "2026-12-01"],
    ]);
  });

  it("takes 30 rows, the most a payroll holds", () => {
    expect(rowsOf(csv(HEADER, ...Array.from({ length: 30 }, (_, i) => line(i + 1))))).toHaveLength(30);
  });

  it("works without a header row, in the template's column order", () => {
    expect(rowsOf(csv(line(1), line(2))).map((r) => r.address)).toEqual([addr(1), addr(2)]);
  });

  it("reads columns by their header names, in any order, and ignores columns it doesn't know", () => {
    const rows = rowsOf(csv("Start,Frequency,Notes,Wallet,Pay,Full name", `2026-12-03,Monthly,contractor,${addr(4)},900,Jordan Lee`));
    expect(rows[0]).toMatchObject({ name: "Jordan Lee", address: addr(4), amount: "900", freq: "monthly", start: "2026-12-03" });
  });

  it("reads a block pasted from a spreadsheet (tab-separated)", () => {
    const rows = rowsOf(["Name\tWallet address\tAmount\tHow often\tStart date", `Maya Ortiz\t${addr(5)}\t$1,250.00\tEvery 2 weeks\t12/1/2026`].join("\n"));
    expect(rows[0]).toMatchObject({ name: "Maya Ortiz", amount: "$1,250.00", freq: "biweekly", start: "2026-12-01" });
  });

  it("a blank start date means today", () => {
    expect(rowsOf(csv(HEADER, line(1, { start: "" })))[0].start).toBe("2026-12-11");
  });

  it("keeps people already typed on the form and drops empty rows", () => {
    const typed = newRow({ name: "Typed In", address: addr(9), amount: "50" });
    const empty = newRow();
    const rows = rowsOf(csv(HEADER, line(1)), [typed, empty]);
    expect(rows.map((r) => r.name)).toEqual(["Typed In", "Person 1"]);
  });

  it("takes the ticker after an amount when it's the payroll's own money", () => {
    expect(rowsOf(csv(HEADER, line(1, { amount: "1200 pdUSD" })))[0].amount).toBe("1200");
    expect(rowsOf(csv(HEADER, line(1, { amount: "250 ADA" })), [], ADA)[0].amount).toBe("250");
    expect(errorsOf(csv(HEADER, line(1, { amount: "250 ADA" })), [], USD)[0]).toBe('Row 2 (Person 1): "250 ADA" is in ADA, but this payroll pays in pdUSD. Pick ADA under "Pay people in", or change the row.');
  });
});

describe("bad rows: nothing is imported, each problem named by row", () => {
  it("a bad address", () => {
    expect(errorsOf(csv(HEADER, line(1), line(2, { address: "addr_test1qqq-not-real" }), line(3)))).toEqual([
      'Row 3 (Person 2): "addr_test1qqq-not-real" isn\'t a wallet address on the test network. It starts with addr_test1.',
    ]);
  });

  it("a real-money address is named as one", () => {
    const mainnet = "addr1" + "q".repeat(58);
    expect(errorsOf(csv(HEADER, line(1, { address: mainnet })))[0]).toMatch(/^Row 2 \(Person 1\): That's a real-money \(mainnet\) address/);
  });

  it("a bad amount, a zero amount and a missing one", () => {
    expect(errorsOf(csv(HEADER, line(1, { amount: "12x" }), line(2, { amount: "0" }), line(3, { amount: "1.234" }), line(4, { amount: "" })))).toEqual([
      'Row 2 (Person 1): "12x" isn\'t an amount. Write it like 1200 or 62.50.',
      'Row 3 (Person 2): "0" isn\'t an amount. Write it like 1200 or 62.50.',
      'Row 4 (Person 3): "1.234" isn\'t an amount. Write it like 1200 or 62.50.',
      "Row 5 (Person 4): the amount is missing.",
    ]);
  });

  it("31 rows: over the 30-person cap", () => {
    const errors = errorsOf(csv(HEADER, ...Array.from({ length: 31 }, (_, i) => line(i + 1))));
    expect(errors).toEqual(["That's 31 team members. A payroll holds at most 30: split them into two payrolls."]);
  });

  it("the cap counts people already on the form", () => {
    const typed = [newRow({ name: "A", address: addr(100), amount: "1" }), newRow({ name: "B", address: addr(101), amount: "1" })];
    expect(errorsOf(csv(HEADER, ...Array.from({ length: 29 }, (_, i) => line(i + 1))), typed)[0]).toBe(
      "That's 29 team members, plus 2 already on the form. A payroll holds at most 30: split them into two payrolls.",
    );
  });

  it("a duplicate wallet, in the file or already on the form", () => {
    expect(errorsOf(csv(HEADER, line(1), line(2), line(3, { address: addr(1) })))).toEqual(["Row 4 (Person 3): this wallet is already on row 2."]);
    const typed = newRow({ name: "Typed In", address: addr(2), amount: "50" });
    expect(errorsOf(csv(HEADER, line(2)), [typed])).toEqual(["Row 2 (Person 2): this wallet is already on the form."]);
  });

  it("the same wallet with and without its stake part is a duplicate too (the contract pays the signing key)", () => {
    const key = (7).toString(16).padStart(56, "0");
    const withStake = serializeAddressObj(pubKeyAddress(key, "ab".repeat(28)), 0);
    expect(withStake).not.toBe(addr(7));
    expect(errorsOf(csv(HEADER, line(7), line(8, { address: withStake })))).toEqual(["Row 3 (Person 8): this wallet is already on row 2."]);
    const typed = newRow({ name: "Typed In", address: withStake, amount: "50" });
    expect(errorsOf(csv(HEADER, line(7)), [typed])).toEqual(["Row 2 (Person 7): this wallet is already on the form."]);
    // And the list check before signing says the same.
    expect(setupPeopleError([
      { name: "A", address: addr(7), amount: 1n, periodMs: 1, start: NOW },
      { name: "B", address: withStake, amount: 1n, periodMs: 1, start: NOW },
    ], NOW)).toBe("B's wallet is on the list twice.");
  });

  it("a schedule or date it can't read, and a start more than 90 days back", () => {
    expect(errorsOf(csv(HEADER, line(1, { freq: "twice a month" }), line(2, { freq: "" }), line(3, { start: "13/45/2026" }), line(4, { start: "2026-08-01" })))).toEqual([
      'Row 2 (Person 1): "twice a month" isn\'t a schedule. Write weekly, every two weeks or monthly.',
      "Row 3 (Person 2): say how often: weekly, every two weeks or monthly.",
      'Row 4 (Person 3): "13/45/2026" isn\'t a date. Write it like 2026-12-11.',
      "Row 5 (Person 4): the start date 2026-08-01 is more than 90 days back. Back pay goes up to 90 days.",
    ]);
  });

  it("a missing name", () => {
    expect(errorsOf(csv(HEADER, line(1, { name: "" })))).toEqual(["Row 2: the name is missing."]);
  });

  it("an unquoted amount with a comma splits the row: said plainly", () => {
    expect(errorsOf(csv(HEADER, `Alex Rivera,${addr(1)},1,200,weekly,2026-12-01`))).toEqual([
      "Row 2 (Alex Rivera): has 6 columns, not 5. An amount like 1,200 needs quote marks around it, or write 1200.",
    ]);
  });

  it("a header with a column missing", () => {
    expect(errorsOf(csv("name,wallet address,how often", `A,${addr(1)},weekly`))).toEqual([
      'The header row has no "amount" column. Columns: name, wallet address, amount, how often, start date.',
    ]);
  });

  it("the downloaded template, unchanged, is refused row by row", () => {
    const errors = errorsOf(templateCsv(NOW));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^Row 2 \(Alex Rivera\): "addr_test1_pas…ddress" isn't a wallet address/);
  });

  it("an empty paste, and a header with nothing under it", () => {
    expect(errorsOf("\n \n,,,,\n")[0]).toMatch(/^Nothing to import/);
    expect(errorsOf(HEADER + "\n")[0]).toBe("There's a header row but no team members under it.");
  });

  it("lists at most a few problems, then counts the rest", () => {
    const errors = errorsOf(csv(HEADER, ...Array.from({ length: 12 }, (_, i) => line(i + 1, { amount: "x" }))));
    expect(errors).toHaveLength(12);
    expect(shownErrors(errors)).toHaveLength(MAX_SHOWN + 1);
    expect(shownErrors(errors).at(-1)).toBe("…and 4 more.");
  });
});

describe("blank lines and Excel-style quoting", () => {
  it("skips blank lines and empty rows, and row numbers still match the spreadsheet", () => {
    const text = csv(HEADER, "", line(1), ",,,,", "   ", line(2, { amount: "bad" }), "");
    expect(errorsOf(text)).toEqual(['Row 6 (Person 2): "bad" isn\'t an amount. Write it like 1200 or 62.50.']);
    expect(rowsOf(csv(HEADER, "", line(1), "", "", line(2), ""))).toHaveLength(2);
  });

  it("reads quoted fields with commas, doubled quotes, line breaks, CRLF and a byte-order mark", () => {
    const text =
      "﻿" +
      ['"Name","Wallet address","Amount","How often","Start date"', `"Rivera, Alex",${addr(1)},"1,200.00",Weekly,2026-12-01`, `"Sam ""Sammy"" Chen","${addr(2)}","$2,400",Monthly,"Dec 1, 2026"`].join("\r\n") +
      "\r\n";
    const rows = rowsOf(text);
    expect(rows.map((r) => [r.name, r.address, r.amount, r.freq, r.start])).toEqual([
      ["Rivera, Alex", addr(1), "1,200.00", "weekly", "2026-12-01"],
      ['Sam "Sammy" Chen', addr(2), "$2,400", "monthly", "2026-12-01"],
    ]);
  });

  it("a line break inside quotes keeps the next row's number right", () => {
    const text = csv(HEADER, `"Alex\nRivera",${addr(1)},100,weekly,2026-12-01`, line(2, { amount: "nope" }));
    expect(errorsOf(text)).toEqual(['Row 4 (Person 2): "nope" isn\'t an amount. Write it like 1200 or 62.50.']);
  });

  it("Excel's =\"…\" text cells and semicolon files", () => {
    const rows = rowsOf(["name;wallet address;amount;how often;start date", `Priya Nair;="${addr(3)}";="3000";monthly;2026-12-01`].join("\n"));
    expect(rows[0]).toMatchObject({ name: "Priya Nair", address: addr(3), amount: "3000" });
  });

  it("a quote that's never closed", () => {
    expect(errorsOf(csv(HEADER, line(1), `"Alex Rivera,${addr(2)},100,weekly,2026-12-01`))).toEqual(['Row 3: a quote mark (") is never closed.']);
  });

  it("splitCsv keeps each record's first line", () => {
    expect(splitCsv('a,b\r\n"x\r\ny",z\r\nlast,1').map((r) => [r.line, r.cells])).toEqual([
      [1, ["a", "b"]],
      [2, ["x\r\ny", "z"]],
      [4, ["last", "1"]],
    ]);
  });
});

describe("schedules and dates people write", () => {
  it.each([
    ["Weekly", "weekly"],
    ["every week", "weekly"],
    ["Every two weeks", "biweekly"],
    ["every 2 weeks", "biweekly"],
    ["Bi-weekly", "biweekly"],
    ["fortnightly", "biweekly"],
    ["Monthly", "monthly"],
    ["every 30 days", "monthly"],
    ["daily", null],
    ["semi-monthly", null],
  ])("%s → %s", (text, want) => expect(frequencyFrom(text)).toBe(want));

  it.each([
    ["2026-12-01", "2026-12-01"],
    ["2026/12/1", "2026-12-01"],
    ["12/1/2026", "2026-12-01"],
    ["25/11/2026", "2026-11-25"],
    ["12/1/26", "2026-12-01"],
    ["Dec 1, 2026", "2026-12-01"],
    ["1 December 2026", "2026-12-01"],
    ["2026-02-30", null],
    ["tomorrow", null],
  ])("%s → %s", (text, want) => expect(dateFrom(text, NOW)).toBe(want));
});

// Playtest 12-11 ("Demo A"): the money picked was tUSDM, one row said "8 pdUSD",
// the import was refused as "isn't an amount", and Create went ahead with nobody.
describe("a row that names another money (Demo A, 12-11)", () => {
  const PDUSD = tokenById("usdcx");
  const USDM = tokenById("usdm");
  const demo = csv(
    HEADER,
    line(1, { name: "Ana Ruiz", amount: "10" }),
    line(2, { name: "Ben Okafor", amount: "12.50", freq: "every two weeks" }),
    line(3, { name: "Rosa Diaz", amount: "20", freq: "monthly" }),
    line(4, { name: "Kai Brooks", amount: "8 pdUSD", freq: "bi-weekly" }),
    line(5, { name: "Lee Tran", amount: "15" }),
  );

  it("says which money the row names and which one the payroll pays in", () => {
    expect(errorsOf(demo, [], USDM)).toEqual([
      'Row 5 (Kai Brooks): "8 pdUSD" is in pdUSD, but this payroll pays in tUSDM. Pick pdUSD under "Pay people in", or change the row.',
    ]);
  });

  it("a row keeps the money it named: switch the payroll's money and that row is no longer valid", () => {
    const rows = rowsOf(demo, [], PDUSD);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => rowValid(r, PDUSD, rows, NOW))).toBe(true);
    const kai = rows.find((r) => r.name === "Kai Brooks")!;
    expect(kai.amount).toBe("8");
    expect(rowErrors(kai, USDM, rows, NOW).amount).toBe("Your spreadsheet gave this amount in pdUSD; this payroll pays in tUSDM. Type the amount in tUSDM, or pick pdUSD above.");
    // Rows that named no money follow the payroll's money.
    expect(rows.filter((r) => r !== kai).every((r) => rowValid(r, USDM, rows, NOW))).toBe(true);
  });

  it("typing a new amount drops the spreadsheet's money", () => {
    const kai = rowsOf(demo, [], PDUSD).find((r) => r.name === "Kai Brooks")!;
    const typed = withAmount(kai, "9");
    expect(rowErrors(typed, USDM, [typed], NOW).amount).toBeNull();
  });
});

// Hand test 12-12: rows pasted but never imported were dropped at Create. The
// form now counts them (and holds Create), and a paste that looks like rows
// imports on its own.
describe("rows waiting in the paste box", () => {
  it("counts team-member rows, not the header or blank lines", () => {
    expect(pendingRows("")).toBe(0);
    expect(pendingRows("  \n\t\n")).toBe(0);
    expect(pendingRows(csv(HEADER, line(1), "", line(2), line(3)))).toBe(3);
    expect(pendingRows(csv(line(1), line(2)))).toBe(2);
    expect(pendingRows([HEADER, line(1)].map((l) => l.replace(/,/g, "\t")).join("\r\n") + "\r\n")).toBe(1);
    expect(pendingRows(HEADER)).toBe(0);
  });

  it("counts junk too: anything typed is something to import or clear", () => {
    expect(pendingRows("hello")).toBe(1);
    expect(pendingRows('Alex,"addr_test1 never closed\nSam,x')).toBe(2); // can't be split: counts lines
  });

  it("a spreadsheet paste looks like rows; one value typed into a row doesn't", () => {
    expect(looksLikeRows(line(1))).toBe(true);
    expect(looksLikeRows(csv(HEADER, line(1)))).toBe(true);
    expect(looksLikeRows("Alex\taddr_test1xyz\t1200")).toBe(true);
    expect(looksLikeRows("Ana\nBen")).toBe(true);
    expect(looksLikeRows(addr(1))).toBe(false);
    expect(looksLikeRows("Alex Rivera\r\n")).toBe(false); // one spreadsheet cell
    expect(looksLikeRows("1,200")).toBe(false);
  });
});
