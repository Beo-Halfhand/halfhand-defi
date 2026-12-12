// Team members from a spreadsheet: a pasted block (tabs, from Excel or Google
// Sheets) or a .csv file. Columns: name, wallet address, amount, how often,
// start date. Every row goes through the Set up form's own checks
// (lib/setupRows.ts rowErrors) and then the whole list through
// setupPeopleError (the 30-person cap, duplicates, back pay). It's all or
// nothing: one bad row and nothing is imported, with every problem listed by
// row number. Pure functions; nothing leaves the browser.
import { MAX_PAYEES } from "payday-off-chain";

import { localDate, MAX_BACK_DAYS, setupPeopleError } from "./backpay";
import { isMainnetAddress, MAINNET_ADDRESS_TEXT } from "./format";
import { walletKey } from "./payrolls";
import { blankRow, MAX_NAME, moneyMismatch, newRow, rowErrors, toPerson, type Row } from "./setupRows";
import { type Frequency } from "./schedule";
import { TOKENS, type Token } from "./tokens";

const namesOf = (t: Token) => (t.aliases ?? [t.ticker.toLowerCase()]).map((a) => a.toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean);

/**
 * "1200 USDM" → 1200 and the money it names. The payroll's own money is taken
 * (and kept with the row); another money the app knows is kept too, and the
 * row then fails with a message naming both; a word naming more than one money
 * ("USD") names none; anything else stays and fails as an amount.
 */
function amountAndMoney(text: string, token: Token): { amount: string; money?: string } {
  const m = text.match(/^(.*?)\s*([a-z][a-z0-9]*)$/i);
  if (!m) return { amount: text };
  const word = m[2].toLowerCase();
  const others = TOKENS.filter((t) => t.id !== token.id && namesOf(t).includes(word));
  if (namesOf(token).includes(word)) return { amount: m[1], money: others.length ? undefined : token.ticker };
  if (others.length === 1) return { amount: m[1], money: others[0].ticker };
  return { amount: text };
}

export const COLUMNS_TEXT = "name, wallet address, amount, how often, start date";
/** A team list is a few KB; anything far bigger isn't one. */
export const MAX_IMPORT_BYTES = 100_000;
/** Problems listed at most; the rest are counted. */
export const MAX_SHOWN = 8;

export type ImportResult = { ok: true; rows: Row[] } | { ok: false; errors: string[] };

type CsvRecord = { line: number; cells: string[] };

/** The delimiter a block uses: tabs (pasted from a spreadsheet), semicolons (some European Excel), else commas. */
function delimiterOf(text: string): string {
  const first = text.split(/\r\n|\n|\r/).find((l) => l.trim()) ?? "";
  if (first.includes("\t")) return "\t";
  const count = (c: string) => first.split(c).length - 1;
  return count(";") > count(",") ? ";" : ",";
}

/**
 * CSV (RFC 4180 and what Excel writes): quoted fields may hold the delimiter,
 * line breaks and doubled quotes (""). Each record keeps the line it starts
 * on, so problems name the row a spreadsheet shows. Throws on a quote that's
 * never closed.
 */
export function splitCsv(input: string): CsvRecord[] {
  const text = input.replace(/^﻿/, "");
  const d = delimiterOf(text);
  const out: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let line = 1;
  let start = 1;
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    // Excel's ="00123" keeps text as text.
    const m = !wasQuoted && cell.match(/^="(.*)"$/);
    cells.push(m ? m[1] : cell);
    cell = "";
    wasQuoted = false;
  };
  const endRecord = () => {
    endCell();
    out.push({ line: start, cells });
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell.trim() === "") {
      quoted = true;
      wasQuoted = true;
      cell = "";
    } else if (c === d) endCell();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRecord();
      line++;
      start = line;
    } else cell += c;
  }
  if (quoted) throw new Error(`Row ${start}: a quote mark (") is never closed.`);
  if (cell !== "" || cells.length > 0) endRecord();
  return out;
}

/** "Weekly", "every 2 weeks", "bi-weekly", "Monthly"… → the schedule, or null. */
export function frequencyFrom(text: string): Frequency | null {
  const t = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/^(weekly|week|every week|1 week|7 days|every 7 days)$/.test(t)) return "weekly";
  if (/^(every (two|2|other) weeks?|bi ?weekly|biweekly|fortnightly|two weekly|2 weeks|14 days|every 14 days|every other week)$/.test(t)) return "biweekly";
  if (/^(monthly|month|every month|30 days|every 30 days)$/.test(t)) return "monthly";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
function ymd(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/**
 * A start date as yyyy-mm-dd, or null. Takes 2026-12-01, 2026/12/01,
 * 12/1/2026 (US order; 25/12/2026 is read day first, since there's no month 25)
 * and Dec 1, 2026 / 1 Dec 2026. Blank means today.
 */
export function dateFrom(text: string, now = Date.now()): string | null {
  const t = text.trim();
  if (!t) return localDate(now);
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    return a > 12 ? ymd(y, b, a) : ymd(y, a, b);
  }
  m = t.match(/^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})$/i);
  if (m && MONTHS.includes(m[1].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = t.match(/^(\d{1,2}) ([a-z]{3})[a-z]*\.?,? (\d{4})$/i);
  if (m && MONTHS.includes(m[2].toLowerCase())) return ymd(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

type Col = "name" | "address" | "amount" | "freq" | "start";
const ORDER: Col[] = ["name", "address", "amount", "freq", "start"];
const LABEL: Record<Col, string> = { name: "name", address: "wallet address", amount: "amount", freq: "how often", start: "start date" };

/** Which column is which, from a header row; null when the first row isn't a header. */
function headerOf(cells: string[]): Partial<Record<Col, number>> | null {
  const norm = cells.map((c) => c.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim());
  const isHeader = norm.some((c) => /\bname\b/.test(c)) && norm.some((c) => /wallet|address/.test(c));
  if (!isHeader) return null;
  const map: Partial<Record<Col, number>> = {};
  const take = (col: Col, re: RegExp) => {
    const i = norm.findIndex((c, k) => re.test(c) && !Object.values(map).includes(k));
    if (i >= 0) map[col] = i;
  };
  take("address", /wallet|address/);
  take("freq", /often|frequency|schedule|period|every/);
  take("start", /start|date|from/);
  take("amount", /amount|pay|salary|wage/);
  take("name", /name|member|person|employee/);
  return map;
}

/**
 * How many team-member rows a paste box holds, before anything is imported
 * (hand test 12-12: rows pasted but never imported were dropped at Create).
 * A header row doesn't count; text that can't be split counts its lines.
 */
export function pendingRows(text: string): number {
  if (!text.trim()) return 0;
  let records: CsvRecord[];
  try {
    records = splitCsv(text).filter((r) => r.cells.some((c) => c.trim()));
  } catch {
    return text.split(/\r\n|\n|\r/).filter((l) => l.trim()).length;
  }
  return records.length > 0 && headerOf(records[0].cells) ? records.length - 1 : records.length;
}

/** A paste that looks like spreadsheet rows (tabs, more than one line, or a comma/semicolon row), not one value typed into a row by hand. */
export function looksLikeRows(pasted: string): boolean {
  const t = pasted.trim();
  return /[\t\r\n]/.test(t) || (t.match(/[,;]/g)?.length ?? 0) >= 2;
}

const quoteShort = (s: string) => `"${s.length > 24 ? s.slice(0, 14) + "…" + s.slice(-6) : s}"`;

/**
 * Read a pasted block or a .csv file into Set up rows. `existing` is what the
 * form already holds: its filled rows count toward the cap and the duplicate
 * check (blank rows are dropped). On success, `rows` is the form's new list.
 */
export function importRows(text: string, token: Token, existing: Row[], now = Date.now()): ImportResult {
  if (text.length > MAX_IMPORT_BYTES) return { ok: false, errors: ["That's too big for a team list. Import at most 30 rows: name, wallet address, amount, how often, start date."] };
  let records: CsvRecord[];
  try {
    records = splitCsv(text).filter((r) => r.cells.some((c) => c.trim()));
  } catch (e) {
    return { ok: false, errors: [(e as Error).message] };
  }
  if (records.length === 0) return { ok: false, errors: [`Nothing to import. Paste rows with these columns: ${COLUMNS_TEXT}.`] };

  const header = headerOf(records[0].cells);
  const cols: Partial<Record<Col, number>> = header ?? { name: 0, address: 1, amount: 2, freq: 3, start: 4 };
  if (header) {
    records = records.slice(1);
    const missing = ORDER.filter((c) => c !== "start" && cols[c] === undefined);
    if (missing.length) return { ok: false, errors: [`The header row has no ${missing.map((c) => `"${LABEL[c]}"`).join(" or ")} column. Columns: ${COLUMNS_TEXT}.`] };
    if (records.length === 0) return { ok: false, errors: ["There's a header row but no team members under it."] };
  }
  const width = header ? Math.max(...Object.values(cols).map((i) => i! + 1)) : 5;
  const kept = existing.filter((r) => !blankRow(r));
  const errors: string[] = [];

  const total = kept.length + records.length;
  if (total > MAX_PAYEES)
    errors.push(
      `That's ${records.length} team members${kept.length ? `, plus ${kept.length} already on the form` : ""}. A payroll holds at most ${MAX_PAYEES}: split them into two payrolls.`,
    );

  const lineOf = new Map<number, number>();
  const amountText = new Map<number, string>();
  const fresh: Row[] = [];
  for (const rec of records) {
    const at = (c: Col) => (cols[c] === undefined ? "" : (rec.cells[cols[c]!] ?? "").trim());
    const extra = rec.cells.slice(width).filter((c) => c.trim());
    const name = at("name");
    const who = `Row ${rec.line}${name ? ` (${name.slice(0, 30)})` : ""}`;
    if (extra.length) {
      errors.push(`${who}: has ${width + extra.length} columns, not ${width}. An amount like 1,200 needs quote marks around it, or write 1200.`);
      continue;
    }
    const freqText = at("freq");
    const freq = frequencyFrom(freqText);
    const startText = at("start");
    const start = dateFrom(startText, now);
    // "1200 pdUSD", "1200 USDM" or "250 ADA": the name of the payroll's own money may ride along (another money's is refused below).
    const { amount, money } = amountAndMoney(at("amount"), token);
    const row = newRow({ name, address: at("address"), amount, freq: freq ?? "weekly", start: start ?? "", money });
    lineOf.set(row.key, rec.line);
    amountText.set(row.key, at("amount"));
    fresh.push(row);
    if (!freq) errors.push(freqText ? `${who}: ${quoteShort(freqText)} isn't a schedule. Write weekly, every two weeks or monthly.` : `${who}: say how often: weekly, every two weeks or monthly.`);
    if (!start) errors.push(`${who}: ${quoteShort(startText)} isn't a date. Write it like ${localDate(now)}.`);
  }

  // The form's own checks, row by row, against everything on the list.
  const all = [...kept, ...fresh];
  for (const row of fresh) {
    const e = rowErrors(row, token, all, now);
    const n = lineOf.get(row.key)!;
    const who = `Row ${n}${row.name.trim() ? ` (${row.name.trim().slice(0, 30)})` : ""}`;
    if (e.name) errors.push(!row.name.trim() ? `${who}: the name is missing.` : `${who}: the name is over ${MAX_NAME} letters.`);
    if (e.address) {
      const a = row.address.trim();
      const first = all.find((o) => o.key < row.key && walletKey(o.address) === walletKey(a));
      errors.push(
        !a
          ? `${who}: the wallet address is missing.`
          : isMainnetAddress(a)
            ? `${who}: ${MAINNET_ADDRESS_TEXT}`
            : first
              ? `${who}: this wallet is already ${lineOf.has(first.key) ? `on row ${lineOf.get(first.key)}` : "on the form"}.`
              : `${who}: ${quoteShort(a)} isn't a wallet address on the test network. It starts with addr_test1.`,
      );
    }
    if (e.amount && moneyMismatch(row, token))
      errors.push(`${who}: ${quoteShort(amountText.get(row.key)!)} is in ${row.money}, but this payroll pays in ${token.ticker}. Pick ${row.money} under "Pay people in", or change the row.`);
    else if (e.amount) errors.push(row.amount ? `${who}: ${quoteShort(row.amount)} isn't an amount. Write it like ${token.dollars ? "1200 or 62.50" : "250"}.` : `${who}: the amount is missing.`);
    if (e.start && row.start) errors.push(`${who}: the start date ${row.start} is more than ${MAX_BACK_DAYS} days back. Back pay goes up to ${MAX_BACK_DAYS} days.`);
  }
  if (errors.length) return { ok: false, errors };

  // And the whole list, as createPayroll checks it again before signing.
  const listError = setupPeopleError(all.map((r) => toPerson(r, token)), now);
  if (listError) return { ok: false, errors: [listError] };
  return { ok: true, rows: all };
}

/** The template behind "Download a template": the header and two example rows to replace. */
export function templateCsv(now = Date.now()): string {
  const d = localDate(now);
  return [
    "name,wallet address,amount,how often,start date",
    `Alex Rivera,addr_test1_paste_their_wallet_address,1200,weekly,${d}`,
    `Sam Chen,addr_test1_paste_their_wallet_address,2400,every two weeks,${d}`,
  ].join("\r\n") + "\r\n";
}

/** The problems to show: the first MAX_SHOWN, then a count of the rest. */
export function shownErrors(errors: string[]): string[] {
  return errors.length <= MAX_SHOWN ? errors : [...errors.slice(0, MAX_SHOWN), `…and ${errors.length - MAX_SHOWN} more.`];
}
