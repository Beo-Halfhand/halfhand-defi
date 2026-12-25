import { reserveTotal, withdrawable } from "payday-off-chain";
import { describe, expect, it } from "vitest";

import { gained } from "./activity";
import { plainError } from "./errors";
import type { Person } from "./payday";
import { freeNow, nothingFreeText, outPicks, plainRefusal, plainUnitsDown, refusedAsMoved, shortAfter, staysLine, strayOutput, tooMuchText } from "./takeOut";
import { money, parseMoney, type Token } from "./tokens";
import { TX_WINDOW_MS } from "./txWindow";

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 25, 10).getTime();
const USD: Token = { id: "usdm", label: "", blurb: "", unit: "ab".repeat(28) + "01", decimals: 6, dollars: true, ticker: "tUSDM" };
const ADA: Token = { id: "ada", label: "", blurb: "", unit: "lovelace", decimals: 6, dollars: false, ticker: "tADA" };
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;
/** $100 a week for a start `daysAgo` days back, `paid` collected. */
const who = (daysAgo: number, paid = 0, over: Partial<Person> = {}): Person => ({
  index: 0, address: "a", name: "Alex Rivera", amount: $(100), periodMs: 7 * DAY, start: NOW - daysAgo * DAY, paid: $(paid), owed: 0n, ...over,
});
const withOwed = (p: Person): Person => ({ ...p, owed: BigInt(Math.max(0, Math.floor((NOW - p.start) / p.periodMs))) * p.amount - p.paid });
const pay = (balance: bigint, people: Person[], token = USD) => ({ token, balance, people: people.map(withOwed) });

describe("what can be taken out", () => {
  it("everything but earned pay and its fee at the 5% cap", () => {
    const f = freeNow(pay($(1000), [who(8)]), NOW); // one week earned
    expect(f).toEqual({ free: $(895), earned: $(100), kept: $(105), floor: 0n });
  });
  it("half the team has collected: only the other half's pay is kept", () => {
    expect(freeNow(pay($(1000), [who(8, 100), who(8)]), NOW).free).toBe($(895));
  });
  it("a payday inside the payment's time window is kept already", () => {
    const soon = who(0, 0, { start: NOW - 7 * DAY + TX_WINDOW_MS - 1_000 });
    const later = who(0, 0, { start: NOW - 7 * DAY + TX_WINDOW_MS + 1_000 });
    expect(freeNow(pay($(1000), [soon]), NOW).free).toBe($(895));
    expect(freeNow(pay($(1000), [later]), NOW).free).toBe($(1000));
  });
  it("a tADA payroll keeps 20 tADA too", () => {
    expect(freeNow(pay(50_000_000n, [], ADA), NOW)).toMatchObject({ free: 30_000_000n, floor: 20_000_000n });
    expect(freeNow(pay(19_000_000n, [], ADA), NOW).free).toBe(0n);
  });
  it("is the library's own number (the one the contract checks)", () => {
    const stopped = who(60, 100, { end: NOW - 40 * DAY }); // 2 weeks earned before the stop, one collected
    const p = pay($(1777.77), [who(15), who(30, 200), who(3), stopped]);
    const payees = p.people.map((x) => ({ address: x.address, amount: x.amount, start: x.start, period: x.periodMs, claimed: x.paid, end: x.end ?? null }));
    expect(freeNow(pay($(1000), [stopped]), NOW).earned).toBe($(100));
    expect(freeNow(p, NOW).free).toBe(withdrawable(payees, { policy: USD.unit.slice(0, 56), name: "01" }, p.balance, NOW + TX_WINDOW_MS));
    expect(freeNow(p, NOW).kept).toBe(reserveTotal(payees, NOW + TX_WINDOW_MS));
  });
});

describe("the two quick picks", () => {
  it("keep the next payday covered, then everything; what each leaves is enough", () => {
    const p = pay($(1000), [who(8)]);
    const [next, all] = outPicks(p, 50, NOW);
    expect(next.id).toBe("next");
    expect(all).toMatchObject({ id: "all", amount: $(895) });
    // The pick leaves the next payday covered; one cent more doesn't (pay is in whole cents, the pick rounds down to one).
    expect(shortAfter(p, next.amount, 50, NOW)).toMatchObject({ already: false });
    expect(shortAfter(p, next.amount, 50, NOW)!.date).toBeGreaterThan(NOW + 7 * DAY);
    expect(shortAfter(p, next.amount + 10_000n, 50, NOW)!.date).toBeLessThan(NOW + 7 * DAY);
  });
  it("a payday that was short anyway isn't blamed on taking money out; an earlier one that becomes short is", () => {
    const p = pay($(1000), [who(8)]); // covers 8 more weeks, the 9th is short with nothing taken out
    expect(shortAfter(p, $(0.01), 50, NOW)).toBeNull(); // far off, and not this payment's doing
    const thin = pay($(300), [who(8)]); // the 2nd payday from now is short already
    const before = shortAfter(thin, 0n, 50, NOW)!;
    expect(before.already).toBe(true);
    expect(shortAfter(thin, $(0.01), 50, NOW)).toEqual({ date: before.date, by: before.by + $(0.01), already: true });
    expect(shortAfter(p, $(250), 50, NOW)!.already).toBe(false);
  });
  it("until PayDay's fee is read, only 'everything' is offered", () => {
    expect(outPicks(pay($(1000), [who(8)]), null, NOW).map((k) => k.id)).toEqual(["all"]);
  });
  it("nobody scheduled: only 'everything'", () => {
    expect(outPicks(pay($(50), []), 50, NOW)).toEqual([{ id: "all", label: "Everything that's free", amount: $(50) }]);
  });
  it("a part-cent is never offered: the box takes what the pick shows, and it fits", () => {
    const p = pay($(50) + 7_777n, []);
    const all = outPicks(p, 50, NOW)[0].amount;
    expect(parseMoney(plainUnitsDown(all, USD), USD)).toBe($(50));
    expect(plainUnitsDown(12_345_678n, ADA)).toBe("12.345678");
    expect(plainUnitsDown(12_000_000n, ADA)).toBe("12");
  });
});

describe("words", () => {
  it("too much: says how much is possible and why the rest stays", () => {
    expect(tooMuchText(pay($(1000), [who(8)]), NOW)).toBe("That's too much. You can take out up to $895.00 right now. $105.00 stays in: pay your team has earned and can collect, with room for PayDay's fee.");
  });
  it("less than a cent isn't offered", () => {
    const p = pay($(100) + 3_500n, [who(8, 0, { amount: 95_238_095n })]); // keeps $99.99999975
    expect(freeNow(p, NOW).free).toBe(0n);
    expect(nothingFreeText(p, NOW)).toContain("Nothing can be taken out right now.");
  });
  it("nothing free never says that more stays than there is", () => {
    expect(nothingFreeText(pay($(50), [who(8)]), NOW)).toBe("Nothing can be taken out right now. Your team has earned pay that comes first: $105.00 with room for PayDay's fee. This one holds $50.00.");
    expect(nothingFreeText(pay(5_000_000n, [], ADA), NOW)).toBe("Nothing can be taken out right now. A payroll in tADA has to keep 20 tADA. This one holds 5 tADA.");
  });
  it("nothing free: an empty payroll, and one that only holds earned pay", () => {
    expect(nothingFreeText(pay(0n, []), NOW)).toBe("There's no money in this payroll.");
    expect(nothingFreeText(pay($(50), [who(8)]), NOW)).toContain("Nothing can be taken out right now.");
    expect(tooMuchText(pay($(50), [who(8)]), NOW)).toContain("Nothing can be taken out right now.");
  });
  it("tADA: the 20 that stay are named", () => {
    expect(staysLine(pay(50_000_000n, [], ADA), NOW)).toBe("A payroll in tADA also keeps 20 tADA for itself.");
    expect(money(1_500_000n, ADA)).toBe("1.5 tADA");
  });
  it("a refusal reaches the screen as written", () => {
    expect(plainError(plainRefusal("Only this."))).toBe("Only this.");
  });
});

describe("where the money goes", () => {
  const pot = { address: "script", id: "nft" };
  const back = { address: "script", value: { lovelace: 1n, nft: 1n } };
  it("the signer's wallet and the payroll itself are fine", () => {
    expect(strayOutput([back, { address: "me", value: { lovelace: 1n } }], "me", pot)).toBeNull();
  });
  it("anything else is caught, also the payroll's address without its own marker", () => {
    const thief = { address: "thief", value: { lovelace: 1n } };
    expect(strayOutput([back, thief], "me", pot)).toBe(thief);
    const lost = { address: "script", value: { lovelace: 1n } };
    expect(strayOutput([back, lost], "me", pot)).toBe(lost);
  });
});

describe("two people at once", () => {
  const POT_TX = "ab".repeat(32);
  const rejected = (cause: string) => Object.assign(new Error("refused"), { code: "REJECTED", cause: new Error(cause) });
  it("the payroll's coin is gone: someone else used it", () => {
    expect(refusedAsMoved(rejected(`UtxoFailure (BadInputsUTxO (fromList [TxIn (TxId {unTxId = SafeHash "${POT_TX}"}) (TxIx {unTxIx = 0})]))`), `${POT_TX}#0`)).toBe("payroll");
    expect(refusedAsMoved(rejected(`BadInputsUTxO ${POT_TX}#0`), `${POT_TX}#0`)).toBe("payroll");
    expect(refusedAsMoved({ code: "REJECTED", message: "x", cause: { message: `BadInputsUTxO TxIn (TxId {unTxId = SafeHash \"${POT_TX}\"}) (TxIx {unTxIx = 12})` } }, `${POT_TX}#12`)).toBe("payroll");
  });
  it("another coin is gone, also the wallet's own from the payroll's last transaction: nobody else is blamed", () => {
    expect(refusedAsMoved(rejected(`BadInputsUTxO ${"cd".repeat(32)}#0`), `${POT_TX}#0`)).toBe("spent");
    expect(refusedAsMoved(rejected(`BadInputsUTxO TxIn (TxId {unTxId = SafeHash "${POT_TX}"}) (TxIx {unTxIx = 2})`), `${POT_TX}#0`)).toBe("spent");
    expect(refusedAsMoved(rejected("ConwayMempoolFailure \"All inputs are spent. Transaction has probably already been included\""), `${POT_TX}#0`)).toBe("spent");
  });
  it("any other reason is left to its own words", () => {
    expect(refusedAsMoved(rejected("FeeTooSmallUTxO"), `${POT_TX}#0`)).toBeNull();
    expect(refusedAsMoved(Object.assign(new Error("x"), { code: "SUBMIT_FAILED" }), `${POT_TX}#0`)).toBeNull();
  });
});

describe("the history says where it went", () => {
  const amt = (unit: string, q: number) => ({ unit, quantity: String(q) });
  const pot = (q: number) => ({ address: "script", amount: [amt("usd", q), amt("nft", 1)] });
  it("the wallet that gained; not the payroll, not collateral, not a wallet that only paid the network fee", () => {
    const inputs = [pot(100), { address: "me", amount: [amt("lovelace", 9)] }, { address: "x", amount: [amt("usd", 5)], collateral: true }];
    expect(gained(inputs, [pot(60), { address: "me", amount: [amt("usd", 40)] }], "usd", "nft")).toEqual(["me"]);
  });
  it("in tADA, a wallet's own change isn't a gain", () => {
    const inputs = [{ address: "script", amount: [amt("lovelace", 100), amt("nft", 1)] }, { address: "payer", amount: [amt("lovelace", 50)] }];
    const outputs = [{ address: "script", amount: [amt("lovelace", 60), amt("nft", 1)] }, { address: "friend", amount: [amt("lovelace", 40)] }, { address: "payer", amount: [amt("lovelace", 49)] }];
    expect(gained(inputs, outputs, "lovelace", "nft")).toEqual(["friend"]);
  });
});
