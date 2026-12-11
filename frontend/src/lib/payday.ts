import type { BrowserWallet } from "@meshsdk/core";
import { keyHashOf, owed, PaydayContract, payments, type Pot } from "payday-off-chain";

import { chainGet, provider } from "./chain";
import { knownApproverAddresses, nameFor, rememberApproverAddresses, rememberName } from "./people";
import { setupPeopleError, toPayees, type NewPerson } from "./backpay";
import { approverShown, fundBlocked, NOT_MINE_LABEL, orderPayrolls } from "./payrolls";
import { nextPayday as nextPaydayOf } from "./schedule";
import { followOtherTabs, resumeUnclear, sendAndConfirm, type ChainLook, type Sendable } from "./send";
import { tokenByUnit, type Token } from "./tokens";
import { walletBalance, type Balance } from "./wallet";

// The screens talk to Payday only through this module, in plain terms:
// people, amounts, schedules, payments. Underneath, every action is a real
// Preprod transaction built by the off-chain library (../off-chain) against
// the launch record the deploy component wrote (deployments/preprod.json).
// Chain details (transaction id, wallet address) ride along for "Details".

export type Person = {
  index: number;
  address: string;
  name: string | null;
  /** Pay per period, in the token's base units. */
  amount: bigint;
  periodMs: number;
  /** Unix ms of the first period's start. */
  start: number;
  /** Unix ms pay stops, if stopped. */
  end?: number;
  paid: bigint;
  /** Earned and not yet claimed. */
  owed: bigint;
};

export type NewPayroll = {
  name: string;
  token: Token;
  /** Wallet addresses of the people who approve payroll changes. */
  approvers: string[];
  approvalsNeeded: number;
  /** People paid from the start, each with a start date up to MAX_BACK_DAYS back (back pay). */
  people?: NewPerson[];
};

export type Payroll = {
  id: string;
  name: string;
  token: Token;
  balance: bigint;
  /** Approvers' signing keys. */
  approvers: string[];
  /** The same approvers as addresses to show: as entered at setup when this browser knows it, else the key's plain address. */
  approverAddresses: string[];
  approvalsNeeded: number;
  people: Person[];
  /** Created in this browser. False: someone else created it and listed you as an approver. */
  mine: boolean;
};

export type MyPay = {
  token: Token;
  payrollName: string;
  earned: bigint;
  paid: bigint;
  ready: bigint;
  /** Payday's fee on a claim of `ready`: it comes out of the payroll, on top of the pay. */
  fee: bigint;
  feeBps: number;
  /** Lovelace the payee's wallet adds to the fee's output (it goes to Payday's fee address with the fee). */
  feeAda: bigint;
  nextPayday: number | null;
  /** The payroll can't cover all of it yet: the team needs to add funds. */
  waitingForFunds: boolean;
};

export type Payment = {
  to: string;
  toName: string | null;
  amount: bigint;
  fee: bigint;
  token: Token;
  time: number;
  /** For the Details / Verify view. */
  txHash: string;
};

// A record the deploy wrote just before sending is "pending": the launch may
// not be on chain yet, so nothing is built from it until it says "confirmed".
export const launching = __PAYDAY_RECORD__?.status === "pending";
const record = launching ? null : __PAYDAY_RECORD__;
export const paymentsLive = record !== null;

/** `?demo` in the URL fills the screens with clearly labelled example data. */
export const demoMode = new URLSearchParams(location.search).has("demo");

const notLive = () => new Error("Payments aren't switched on yet. You can try every screen; nothing is sent.");

function contractFor(wallet: BrowserWallet | null): PaydayContract {
  if (!record) throw notLive();
  // Reading needs no wallet; any object with a change address will do until one connects.
  const w = wallet ?? ({ getChangeAddress: async () => "" } as never);
  return new PaydayContract({
    provider,
    network: "preprod",
    networkId: 0,
    wallet: w,
    record,
    // The contract builds only from coins the network confirms (off-chain payer.ts); say which were left out.
    onUnconfirmedUtxos: (refs) => console.warn(`Payday left out ${refs.length} coin(s) your wallet lists but the network doesn't have: ${refs.join(", ")}`),
  });
}

async function myKeyHash(w: BrowserWallet) {
  return keyHashOf(await w.getChangeAddress());
}

// Every payroll action (set up, add, fund, stop, remove, claim) moves the
// payroll to the tx's output, so a payroll there is the sign the reads have
// caught up. lib/send.ts keeps the money buttons off until the chain settles it.
const look: ChainLook = {
  shows: async (txHash) => (await contractFor(null).pots()).some((p) => p.utxo.input.txHash === txHash),
  read: async (w) => {
    const [info, tip, pots] = await Promise.all([
      chainGet<{ valid_contract?: boolean }>(`txs/${w.txHash}`),
      chainGet<{ time?: number }>("blocks/latest"),
      contractFor(null).pots(),
    ]);
    const pot = w.potId ? pots.find((p) => p.id === w.potId) : undefined;
    return {
      tx: info === null ? "missing" : info.valid_contract === false ? "invalid" : "valid",
      tipMs: typeof tip?.time === "number" ? tip.time * 1000 : null,
      potAt: pot ? `${pot.utxo.input.txHash}#${pot.utxo.input.outputIndex}` : null,
      potAtTx: pots.some((p) => p.utxo.input.txHash === w.txHash),
    };
  },
};

const signSendConfirm = (built: Sendable, potId: string | null) => sendAndConfirm(built, potId, look);

/** On load: keep the money buttons off while a send this browser couldn't settle is still open. */
export function resumeUnclearSends(): () => void {
  if (record && !demoMode) resumeUnclear(look);
  return followOtherTabs();
}

const POT_NAMES = "payday.payrollNames";
const potNames = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(POT_NAMES) ?? "{}");
  } catch {
    return {};
  }
};
const rememberPotName = (id: string, name: string) => localStorage.setItem(POT_NAMES, JSON.stringify({ ...potNames(), [id]: name }));

function toPayroll(p: Pot, mine: boolean): Payroll {
  const token = tokenByUnit(p.datum.unit.policy === "" ? "lovelace" : p.datum.unit.policy + p.datum.unit.name);
  const now = Date.now();
  return {
    id: p.id,
    name: mine ? potNames()[p.id] ?? "Your payroll" : NOT_MINE_LABEL,
    token,
    balance: p.balance,
    approvers: p.datum.team.members,
    approverAddresses: p.datum.team.members.map((k) => approverShown(k, knownApproverAddresses())),
    approvalsNeeded: p.datum.team.threshold,
    mine,
    people: p.datum.payees.map((x, index) => ({
      index,
      address: x.address,
      name: nameFor(x.address),
      amount: x.amount,
      periodMs: x.period,
      start: x.start,
      end: x.end ?? undefined,
      paid: x.claimed,
      owed: owed(x, now),
    })),
  };
}

/** Team actions need this many approvers; the app signs with the connected wallet only. */
function oneApproverOnly(needed: number) {
  if (needed > 1)
    throw new Error(`This payroll needs ${needed} approvers to sign. The app supports one approver for now: set approvals to 1.`);
}

// ---- example data (demo mode only; never mixed with real data) ----
const DAY = 86_400_000;
const USD = tokenByUnit(__USDCX_UNIT__ || "demo");
const EX: Token = { ...USD, dollars: true, decimals: 6 };
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;
const weekStart = Date.now() - 23 * DAY;
const EXAMPLE_PEOPLE: Person[] = [
  { index: 0, address: "addr_test1example0mary", name: "Mary Okafor", amount: $(500), periodMs: 7 * DAY, start: weekStart, paid: $(1000), owed: $(500) },
  { index: 1, address: "addr_test1example0luis", name: "Luis Romero", amount: $(1200), periodMs: 14 * DAY, start: weekStart, paid: $(0), owed: $(1200) },
  { index: 2, address: "addr_test1example0anneliese", name: "Anneliese Brandtner-Vasquez", amount: $(3150.5), periodMs: 30 * DAY, start: weekStart - 40 * DAY, paid: $(3150.5), owed: 0n, end: Date.now() - DAY },
];
const EXAMPLE_HISTORY: Payment[] = [
  { to: "addr_test1example0mary", toName: null, amount: $(500), fee: $(5), token: EX, time: Date.now() - 2 * DAY, txHash: "" },
  { to: "addr_test1example0anneliese", toName: null, amount: $(3150.5), fee: $(31.5), token: EX, time: Date.now() - 9 * DAY, txHash: "" },
  { to: "addr_test1example0mary", toName: null, amount: $(500), fee: $(5), token: EX, time: Date.now() - 9 * DAY, txHash: "" },
];

export const payday = {
  /** The connected wallet's ADA and dollars, read from the chain. */
  balance: async (w: BrowserWallet): Promise<Balance> => {
    if (demoMode || !record) return { lovelace: BigInt(await w.getLovelace()), dollars: 0n };
    return walletBalance(w, (a) => provider.fetchAddressUTxOs(a), __USDCX_UNIT__);
  },

  createPayroll: async (w: BrowserWallet, p: NewPayroll): Promise<string> => {
    oneApproverOnly(p.approvalsNeeded);
    if (!p.token.unit) throw new Error("Dollar payroll isn't set up on this server yet (no USDCX_UNIT). Pick ADA, or ask the operator.");
    const c = contractFor(w);
    const me = await myKeyHash(w);
    const members = [...new Set(p.approvers.map(keyHashOf))];
    if (!members.includes(me)) throw new Error("Add yourself as an approver: you're the one signing this.");
    const unit = p.token.unit === "lovelace" ? { policy: "", name: "" } : { policy: p.token.unit.slice(0, 56), name: p.token.unit.slice(56) };
    const people = p.people ?? [];
    const peopleError = setupPeopleError(people);
    if (peopleError) throw new Error(peopleError);
    const { built, potId } = await c.createPot({ team: { members, threshold: p.approvalsNeeded }, unit, deposit: 0n, payees: toPayees(people), signers: [me] });
    // Remember the names before sending: if the result is unclear and it lands
    // later, it still shows here as your payroll. A payroll that never lands
    // leaves an unused entry, which nothing reads.
    rememberPotName(potId, p.name);
    rememberApproverAddresses(p.approvers);
    for (const x of people) rememberName(x.address, x.name);
    return signSendConfirm(built, potId);
  },

  addPerson: async (w: BrowserWallet, payrollId: string, p: { address: string; amount: bigint; periodMs: number; start: number; approvalsNeeded: number }) => {
    oneApproverOnly(p.approvalsNeeded);
    const built = await contractFor(w).addPayee(payrollId, { address: p.address, amount: p.amount, period: p.periodMs, start: p.start });
    return signSendConfirm(built, payrollId);
  },

  /** Add money. A payroll you didn't create is funded only with `confirmedNotMine`. */
  fund: async (w: BrowserWallet, payroll: Payroll, amount: bigint, confirmedNotMine = false) => {
    const blocked = fundBlocked(payroll, confirmedNotMine);
    if (blocked) throw new Error(blocked);
    return signSendConfirm(await contractFor(w).topUp(payroll.id, amount), payroll.id);
  },

  stopPay: async (w: BrowserWallet, payrollId: string, index: number, approvalsNeeded: number) => {
    oneApproverOnly(approvalsNeeded);
    return signSendConfirm(await contractFor(w).cancelPayee(payrollId, index), payrollId);
  },

  removePerson: async (w: BrowserWallet, payrollId: string, index: number, approvalsNeeded: number) => {
    oneApproverOnly(approvalsNeeded);
    return signSendConfirm(await contractFor(w).removePayee(payrollId, index), payrollId);
  },

  /**
   * Every payroll that lists this wallet as an approver: the ones this
   * browser created first (newest first), then ones someone else created.
   */
  myPayrolls: async (w: BrowserWallet | null): Promise<Payroll[]> => {
    if (demoMode)
      return [{ id: "demo", name: "Acme Studio payroll", token: EX, balance: $(8420), approvers: ["you", "sam"], approverAddresses: ["addr_test1example0you", "addr_test1example0sam"], approvalsNeeded: 2, people: EXAMPLE_PEOPLE, mine: true }];
    if (!w || !record) return [];
    const pots = await contractFor(w).potsForMember(await myKeyHash(w));
    return orderPayrolls(pots, Object.keys(potNames())).map((p) => toPayroll(p, p.mine));
  },

  myPay: async (w: BrowserWallet | null): Promise<MyPay | null> => {
    if (demoMode)
      return { token: EX, payrollName: "Acme Studio payroll", earned: $(1500), paid: $(1000), ready: $(500), fee: $(5), feeBps: 100, feeAda: 1_180_000n, nextPayday: weekStart + 28 * DAY, waitingForFunds: false };
    if (!w || !record) return null;
    const c = contractFor(w);
    const [mine] = await c.potsForPayee(await w.getChangeAddress());
    if (!mine) return null;
    const q = await c.quote(mine.pot.id, mine.index);
    const p = mine.pot.datum.payees[mine.index];
    return {
      token: toPayroll(mine.pot, false).token,
      payrollName: potNames()[mine.pot.id] ?? "your team's payroll",
      earned: p.claimed + q.owed,
      paid: p.claimed,
      ready: q.amount,
      fee: q.fee,
      feeBps: q.feeConfig.feeBps,
      feeAda: q.feeAda,
      nextPayday: nextPaydayOf(p.start, p.period, Date.now(), p.end ?? undefined),
      waitingForFunds: q.short,
    };
  },

  claim: async (w: BrowserWallet): Promise<string> => {
    const c = contractFor(w);
    const [mine] = await c.potsForPayee(await w.getChangeAddress());
    if (!mine) throw new Error("This wallet isn't on a payroll.");
    const { built } = await c.claim(mine.pot.id, mine.index);
    return signSendConfirm(built, mine.pot.id);
  },

  /** Public payment history: claims on every payroll (or one), newest first. */
  history: async (): Promise<Payment[]> => {
    if (demoMode) return EXAMPLE_HISTORY;
    if (!record) return [];
    const ids = (await contractFor(null).pots()).map((p) => p.id);
    const list = await payments((path) => chainGet(path), ids, 0, 20);
    return list.map((x) => ({
      to: x.to,
      toName: null, // names never leave the team's browser
      amount: x.amount,
      fee: x.fee,
      token: tokenByUnit(x.unit.policy === "" ? "lovelace" : x.unit.policy + x.unit.name),
      time: x.time,
      txHash: x.txHash,
    }));
  },
};
