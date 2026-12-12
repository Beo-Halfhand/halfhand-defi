// The people on the Set up form, row by row, and the checks each row passes
// before it can go into a new payroll. The form and the spreadsheet import
// (lib/csvImport.ts) use the same checks, so an imported row is held to
// exactly what a typed one is. Pure functions, no browser state.
import { setupStartError, type NewPerson } from "./backpay";
import { isMainnetAddress, isPreprodAddress, MAINNET_ADDRESS_TEXT } from "./format";
import { walletKey } from "./payrolls";
import { dayStart, periodMs, today, type Frequency } from "./schedule";
import { coinName, parseMoney, type Token } from "./tokens";

/**
 * `money`: the money a spreadsheet named after the amount ("8 pdUSD" → "pdUSD"),
 * kept so switching the payroll's money can't quietly turn pdUSD into tUSDM.
 * Typing a new amount drops it (withAmount).
 */
export type Row = { key: number; name: string; address: string; amount: string; freq: Frequency; start: string; money?: string };

/** The longest name the form takes. */
export const MAX_NAME = 60;

let rowKey = 0;
export const newRow = (over: Partial<Omit<Row, "key">> = {}): Row => ({ key: ++rowKey, name: "", address: "", amount: "", freq: "weekly", start: today(), ...over });

/** A row nobody has typed in yet (an empty "+ Add a team member"). */
export const blankRow = (r: Row) => !r.name.trim() && !r.address.trim() && !r.amount.trim();

/** The row with a typed amount: whatever money its spreadsheet named no longer applies. */
export const withAmount = (r: Row, amount: string): Row => ({ ...r, amount, money: undefined });

/** The row's money doesn't match the payroll's: what to say, or null. */
export const moneyMismatch = (r: Row, token: Token): string | null =>
  r.money && r.money !== token.ticker
    ? `Your spreadsheet gave this amount in ${r.money}; this payroll pays in ${token.ticker}. Type the amount in ${token.ticker}, or pick ${r.money} above.`
    : null;

/** What's wrong with each field of a row, or null. `rows` is the whole list (for the duplicate check). */
export function rowErrors(r: Row, token: Token, rows: Row[], now = Date.now()) {
  const address = r.address.trim();
  return {
    name: !r.name.trim() ? "Who are you paying?" : r.name.trim().length > MAX_NAME ? `Keep the name under ${MAX_NAME} letters.` : null,
    address: !isPreprodAddress(address)
      ? isMainnetAddress(address) ? MAINNET_ADDRESS_TEXT : "Paste their wallet address. Ask them for it; it starts with addr_test1."
      : rows.some((o) => o.key < r.key && walletKey(o.address) === walletKey(address))
        ? "This wallet is already on the list."
        : null,
    amount: moneyMismatch(r, token) ?? (parseMoney(r.amount, token) ? null : token.dollars ? "Enter an amount, like 500 or 62.50." : `Enter an amount in ${coinName(token)}, like 250.`),
    start: setupStartError(r.start, now),
  };
}

export const rowValid = (r: Row, token: Token, rows: Row[], now = Date.now()) => Object.values(rowErrors(r, token, rows, now)).every((x) => !x);

export const toPerson = (r: Row, token: Token): NewPerson => ({
  name: r.name.trim(),
  address: r.address.trim(),
  amount: parseMoney(r.amount, token)!,
  periodMs: periodMs(r.freq),
  start: dayStart(r.start),
});
