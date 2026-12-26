// "Take money out": what an approver can move out of a payroll right now, and
// the words for every way it can be refused. Pure functions; lib/payday.ts
// sends and screens/TakeOut.tsx shows.
//
// The contract (spec/payday.md, Withdraw) lets the approvers take everything
// but pay already earned and not collected, plus that pay's fee at its 5% cap,
// plus 20 tADA in a tADA payroll. It names no place for the money, so this app
// does: the wallet that signs, and nothing else (`strayOutput`).
import { ADA_POT_FLOOR, owedTotal, reserveTotal, withdrawable, type Payee, type PayUnit } from "payday-off-chain";

import type { Person } from "./payday";
import { planPeople, upcoming } from "./plan";
import { money, moneyUp, type Token } from "./tokens";
import { TX_WINDOW_MS } from "./txWindow";

/** Off until the build says otherwise (PAYDAY_TAKE_OUT=on, vite.config.ts). */
export const takeOutOn: boolean = __PAYDAY_TAKE_OUT__;

type Pay = { token: Token; balance: bigint; people: Person[] };

const isAda = (t: Token) => t.unit === "lovelace";
const unitOf = (t: Token): PayUnit => (isAda(t) ? { policy: "", name: "" } : { policy: t.unit.slice(0, 56), name: t.unit.slice(56) });
const payeesOf = (people: Person[]): Payee[] =>
  people.map((p) => ({ address: p.address, amount: p.amount, start: p.start, period: p.periodMs, claimed: p.paid, end: p.end ?? null }));

export type Free = {
  /** What can leave right now (in dollars: whole cents, rounded down; less than a cent is nothing). */
  free: bigint;
  /** Pay earned and not collected, counted to the end of the payment's time window, as the contract counts it. */
  earned: bigint;
  /** What the contract keeps back for that pay: `earned` and its fee at the 5% cap. */
  kept: bigint;
  /** What a tADA payroll keeps for itself. */
  floor: bigint;
};

const wholeCents = (a: bigint, t: Token) => {
  const step = t.dollars && t.decimals > 2 ? 10n ** BigInt(t.decimals - 2) : 1n;
  return (a / step) * step;
};

/** What can be taken out at `now` (the contract counts to the payment's upper bound, so a payday inside the window is kept too). */
export function freeNow(p: Pay, now: number): Free {
  const payees = payeesOf(p.people);
  const upper = now + TX_WINDOW_MS;
  return {
    free: wholeCents(withdrawable(payees, unitOf(p.token), p.balance, upper), p.token),
    earned: owedTotal(payees, upper),
    kept: reserveTotal(payees, upper),
    floor: isAda(p.token) ? ADA_POT_FLOOR : 0n,
  };
}

/** Base units → what to type in the amount box, rounded down: never more than can leave. */
export function plainUnitsDown(units: bigint, token: Token): string {
  const shown = token.dollars ? Math.min(2, token.decimals) : token.decimals;
  const down = units / 10n ** BigInt(token.decimals - shown);
  if (shown === 0) return `${down}`;
  const b = 10n ** BigInt(shown);
  const frac = String(down % b).padStart(shown, "0");
  return token.dollars ? `${down / b}.${frac}` : `${down / b}${frac.replace(/0+$/, "") ? `.${frac.replace(/0+$/, "")}` : ""}`;
}

export type OutPick = { id: "next" | "all"; label: string; amount: bigint };

/** Two ways to fill the box: keep the next payday covered (once PayDay's fee is read: `feeBps`), or everything that can leave. */
export function outPicks(p: Pay, feeBps: number | null, now: number): OutPick[] {
  const { free: all, floor } = freeNow(p, now);
  const next = feeBps === null ? undefined : upcoming(planPeople(p), p.balance, feeBps, now, 1)[0];
  const spare = next ? next.balanceAfter - floor : 0n;
  const keepNext = wholeCents(spare < all ? spare : all, p.token);
  const out: OutPick[] = [];
  if (next && keepNext > 0n && keepNext < all) out.push({ id: "next", label: "Keep the next payday covered", amount: keepNext });
  if (all > 0n) out.push({ id: "all", label: "Everything that's free", amount: all });
  return out;
}

/**
 * The first payday the payroll can't cover once `amount` has left, and by how
 * much; null if the coming ones are covered. `already`: it couldn't cover that
 * one before either, so taking money out isn't what makes it short; said only
 * for the paydays the Upcoming list shows, not for one far off.
 */
export function shortAfter(p: Pay, amount: bigint, feeBps: number, now: number): { date: number; by: bigint; already: boolean } | null {
  const days = upcoming(planPeople(p), p.balance - amount, feeBps, now, 12);
  const i = days.findIndex((x) => !x.covered);
  if (i < 0) return null;
  const already = days[i].balanceAfter + amount < 0n;
  return already && i >= 4 ? null : { date: days[i].date, by: -days[i].balanceAfter, already };
}

/** Pay is still to come for someone: taking money out can leave a payday short. */
export const paydaysComing = (p: Pay, now: number): boolean => upcoming(planPeople(p), p.balance, 0, now, 1).length > 0;

/** What one approver can do without the others. Shown before an amount is typed, on a payroll with more than one. */
export const ALONE_TEXT = "Any one approver can do this alone, without asking the others. That includes money meant for later paydays.";
/** The same for the only approver, right after how much can be taken out. */
export const LATER_PAYDAYS_TEXT = "This includes money meant for later paydays.";

/** The fee isn't known, so the amber line about a short payday can't show: say so instead of saying nothing. */
export const feeUnreadText = (failed: boolean) =>
  failed
    ? "PayDay's fee couldn't be read, so this page can't tell whether the coming paydays stay covered."
    : "PayDay's fee is still being read, so this page can't tell yet whether the coming paydays stay covered.";

// ---- the refusals, in the words people see ----

export const NOT_APPROVER_TEXT = "Only this payroll's approvers can take money out, and this wallet isn't one of them. Nothing was sent.";

export const twoSignaturesText = (needed: number) =>
  `This payroll needs ${needed} approvers to sign. PayDay can only ask one wallet for now, so money can't be taken out here yet. It stays in the payroll, and your team can still collect their pay.`;

/** Why some of the balance has to stay. */
export function staysLine(p: Pay, now: number): string {
  const { earned, kept, floor } = freeNow(p, now);
  const parts: string[] = [];
  if (earned > 0n) parts.push(`${moneyUp(kept, p.token)} stays in: pay your team has earned and can collect, with room for PayDay's fee.`);
  if (floor > 0n) parts.push(`A payroll in tADA also keeps ${money(floor, p.token)} for itself.`);
  return parts.join(" ");
}

export function nothingFreeText(p: Pay, now: number): string {
  if (p.balance === 0n) return "There's no money in this payroll.";
  const { earned, kept, floor } = freeNow(p, now);
  const why: string[] = [];
  if (earned > 0n) why.push(`Your team has earned pay that comes first: ${moneyUp(kept, p.token)} with room for PayDay's fee.`);
  if (floor > 0n) why.push(`A payroll in tADA has to keep ${money(floor, p.token)}${earned > 0n ? " as well" : ""}.`);
  return `Nothing can be taken out right now. ${why.join(" ")} This one holds ${money(p.balance, p.token)}.`.replace("  ", " ");
}

export function tooMuchText(p: Pay, now: number): string {
  const { free } = freeNow(p, now);
  if (free === 0n) return nothingFreeText(p, now);
  return `That's too much. You can take out up to ${money(free, p.token)} right now. ${staysLine(p, now)}`.trim();
}

/** The payroll isn't the one the page showed. The amount may still fit, but what the page said about the rest isn't true any more. */
export const changedText = (now: Pay) =>
  `This payroll changed since the page last read it. It holds ${money(now.balance, now.token)} now. Nothing was sent. Check the new numbers, then press again.`;

export const MOVED_TEXT =
  "Someone else used this payroll at the same moment: a team member collected, or another approver changed something. Your request was refused and moved nothing. Check the new balance, then try again.";

/** The same for Stop pay and Remove: it's the team to look at, not the balance. */
export const MOVED_PERSON_TEXT =
  "Someone else used this payroll at the same moment: a team member collected, or another approver changed something. Your request was refused and changed nothing. Look at the team list, then try again.";

export const SPENT_TEXT =
  "The network refused this: money it uses had just moved. That can be another tab, another approver, or a team member collecting. Look at the balance and Payment history before you try again.";

export const STRAY_TEXT =
  "PayDay stopped this before your wallet was asked: the money would have gone somewhere other than your wallet. Nothing was sent. Disconnect, connect again and retry.";

/** An error whose message is already what the person should read (lib/errors.ts passes it on). */
export const plainRefusal = (message: string) => Object.assign(new Error(message), { code: "TAKE_OUT" });
/**
 * Refused for what the payroll is now, not for the network or the wallet: the
 * screen's numbers may be old and should be read again. Not when this wallet
 * was removed as an approver: the payroll would leave the page, and the reason with it.
 */
export const showsOldNumbers = (e: unknown): boolean => {
  const x = e as { code?: unknown; message?: unknown } | null;
  return x?.code === "TAKE_OUT" && x.message !== NOT_APPROVER_TEXT;
};

type Out = { address: string; value: Readonly<Record<string, unknown>> };

/**
 * The first output that goes anywhere but the signer's wallet or back into the
 * same payroll, or null. Checked on the finished transaction, before the wallet
 * is asked, so no fault further down can send the money elsewhere.
 */
export function strayOutput(outputs: readonly Out[], to: string, pot: { address: string; id: string }): Out | null {
  return (
    outputs.find((o) => o.address !== to && !(o.address === pot.address && Object.prototype.hasOwnProperty.call(o.value, pot.id))) ?? null
  );
}

/**
 * Why the network refused a payment that was fine a moment ago: "payroll" when
 * the payroll's own output (`potRef`, "txHash#index") is among the ones it no
 * longer has, "spent" when it only says that what the payment uses is gone,
 * null for any other reason.
 */
export function refusedAsMoved(err: unknown, potRef: string | null): "payroll" | "spent" | null {
  const e = err as { code?: unknown; cause?: unknown; message?: unknown };
  if (e?.code !== "REJECTED") return null;
  const c = e.cause;
  let text = `${String(e.message ?? "")} ${typeof c === "string" ? c : String((c as Error)?.message ?? "")}`;
  try {
    text += JSON.stringify(c) ?? "";
  } catch {
    /* not plain data: what we have will do */
  }
  const [hash, index] = (potRef ?? "").split("#");
  if (/BadInputsUTxO/.test(text)) {
    // TxIn (TxId {unTxId = SafeHash "<hash>"}) (TxIx {unTxIx = <index>}), or <hash>#<index>
    const named = hash ? [...text.matchAll(new RegExp(`${hash}(?:[^0-9A-Za-z]*TxIx[^0-9]*|#)([0-9]+)`, "g"))] : [];
    return named.some((m) => m[1] === index) ? "payroll" : "spent";
  }
  return /All inputs are spent/i.test(text) ? "spent" : null;
}
