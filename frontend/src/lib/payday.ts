import { customNetwork, type BrowserWallet, type NetworkInput } from "@meshsdk/core";
import { keyHashOf, owed, PaydayContract, type Pot } from "payday-off-chain";

import { payrollActivity } from "./activity";
import { chainGet, provider } from "./chain";
import { knownApproverAddresses, nameFor, rememberApproverAddresses, rememberName } from "./people";
import { setupPeopleError, toPayees, type NewPerson } from "./backpay";
import { approverShown, fundBlocked, NOT_MINE_LABEL, orderPayrolls } from "./payrolls";
import { nextPayday as nextPaydayOf } from "./schedule";
import { followOtherTabs, resumeUnclear, sendAndConfirm, type ChainLook, type Sendable } from "./send";
import type { Activity } from "./records";
import { tokenByUnit, type Token } from "./tokens";
import { sameAccount, walletBalance, type Balance } from "./wallet";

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
  /** PayDay's fee on a claim of `ready`: it comes out of the payroll, on top of the pay. */
  fee: bigint;
  feeBps: number;
  /** Lovelace the payee's wallet adds to the fee's output (it goes to PayDay's fee address with the fee). */
  feeAda: bigint;
  nextPayday: number | null;
  /** The payroll can't cover all of it yet: the team needs to add funds. */
  waitingForFunds: boolean;
  /** Their schedule, for "Add paydays to my calendar". */
  amount: bigint;
  periodMs: number;
  end?: number;
};


// A record the deploy wrote just before sending is "pending": the launch may
// not be on chain yet, so nothing is built from it until it says "confirmed".
export const launching = __PAYDAY_RECORD__?.status === "pending";
const record = launching ? null : __PAYDAY_RECORD__;
export const paymentsLive = record !== null;

/** `?demo` in the URL fills the screens with clearly labelled example data. */
export const demoMode = new URLSearchParams(location.search).has("demo");

const notLive = () => new Error("Payments aren't switched on yet. You can try every screen; nothing is sent.");

// Preprod, or in a devnet build (the bot walk-through) that devnet's own slot clock.
const NETWORK: NetworkInput = __PAYDAY_DEVNET__ ? customNetwork({ name: "devnet", magic: __PAYDAY_DEVNET__.magic, systemStart: __PAYDAY_DEVNET__.systemStart, slotLengthMs: __PAYDAY_DEVNET__.slotLengthMs, epochLength: __PAYDAY_DEVNET__.epochLength }) : "preprod";

function contractFor(wallet: BrowserWallet | null): PaydayContract {
  if (!record) throw notLive();
  // Reading needs no wallet; any object with a change address will do until one connects.
  const w = wallet ?? ({ getChangeAddress: async () => "" } as never);
  return new PaydayContract({
    provider,
    network: NETWORK,
    networkId: 0,
    wallet: w,
    record,
    // The contract builds only from coins the network confirms (off-chain payer.ts); say which were left out.
    onUnconfirmedUtxos: (refs) => console.warn(`PayDay left out ${refs.length} coin(s) your wallet lists but the network doesn't have: ${refs.join(", ")}`),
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
// A made-up team for screenshots and the pitch: Northwind Studio. Never real names or handles.
const DAY = 86_400_000;
const USD = tokenByUnit(__USDCX_UNIT__ || "demo");
const EX: Token = { ...USD, dollars: true, decimals: 6 };
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;
const NOW = Date.now();
export const DEMO_TEAM = "Northwind Studio";
/** Clearly not a real address: shown in the header in demo mode. */
export const DEMO_ADDRESS = "addr_test1qdemo0northwind0studio0example0only0n7wd";
const ALEX = "addr_test1qdemo0alex0rivera0example0only0a4rv";
const SAM = "addr_test1qdemo0sam0chen0example0only0s8cn";
const PRIYA = "addr_test1qdemo0priya0nair0example0only0p2nr";
const EXAMPLE_PEOPLE: Person[] = [
  { index: 0, address: ALEX, name: "Alex Rivera", amount: $(1200), periodMs: 7 * DAY, start: NOW - 23 * DAY, paid: $(2400), owed: $(1200) },
  { index: 1, address: SAM, name: "Sam Chen", amount: $(2400), periodMs: 14 * DAY, start: NOW - 20 * DAY, paid: $(2400), owed: 0n },
  { index: 2, address: PRIYA, name: "Priya Nair", amount: $(3000), periodMs: 30 * DAY, start: NOW - 25 * DAY, paid: 0n, owed: 0n },
];
const ex = (kind: Activity["kind"], label: string, daysAgo: number, amount: number, member: string | null = null, memberName: string | null = null): Activity => ({
  kind, label, time: NOW - daysAgo * DAY, member, memberName, amount: $(amount), fee: kind === "collected" ? $(amount * 0.005) : 0n, token: EX, payrollName: DEMO_TEAM, txHash: "",
});
const EXAMPLE_HISTORY: Activity[] = [
  ex("collected", "Collected pay", 2, 1200, ALEX, "Alex Rivera"),
  ex("funding", "Added funds", 3, 3500),
  ex("collected", "Collected pay", 6, 2400, SAM, "Sam Chen"),
  ex("collected", "Collected pay", 9, 1200, ALEX, "Alex Rivera"),
  ex("change", "Added Priya Nair", 25, 0, PRIYA, "Priya Nair"),
  ex("funding", "Added funds", 25, 10_000),
  ex("change", "Set up payroll", 26, 0),
];
const EXAMPLE_PAYROLL: Payroll = {
  id: "demo", name: DEMO_TEAM, token: EX, balance: $(8676),
  approvers: ["you", "sam", "priya"], approverAddresses: [DEMO_ADDRESS, SAM, PRIYA], approvalsNeeded: 2,
  people: EXAMPLE_PEOPLE, mine: true,
};

export const payday = {
  /** The connected wallet's ADA and dollars, read from the chain. */
  balance: async (w: BrowserWallet): Promise<Balance> => {
    if (demoMode || !record) return { lovelace: BigInt(await w.getLovelace()), dollars: 0n };
    return walletBalance(w, (a) => provider.fetchAddressUTxOs(a), __USDCX_UNIT__);
  },

  createPayroll: async (w: BrowserWallet, p: NewPayroll): Promise<string> => {
    oneApproverOnly(p.approvalsNeeded);
    await sameAccount(w);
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
    await sameAccount(w);
    const built = await contractFor(w).addPayee(payrollId, { address: p.address, amount: p.amount, period: p.periodMs, start: p.start });
    return signSendConfirm(built, payrollId);
  },

  /** Add money. A payroll you didn't create is funded only with `confirmedNotMine`. */
  fund: async (w: BrowserWallet, payroll: Payroll, amount: bigint, confirmedNotMine = false) => {
    const blocked = fundBlocked(payroll, confirmedNotMine);
    if (blocked) throw new Error(blocked);
    await sameAccount(w);
    return signSendConfirm(await contractFor(w).topUp(payroll.id, amount), payroll.id);
  },

  stopPay: async (w: BrowserWallet, payrollId: string, index: number, approvalsNeeded: number) => {
    oneApproverOnly(approvalsNeeded);
    await sameAccount(w);
    return signSendConfirm(await contractFor(w).cancelPayee(payrollId, index), payrollId);
  },

  removePerson: async (w: BrowserWallet, payrollId: string, index: number, approvalsNeeded: number) => {
    oneApproverOnly(approvalsNeeded);
    await sameAccount(w);
    return signSendConfirm(await contractFor(w).removePayee(payrollId, index), payrollId);
  },

  /**
   * Every payroll that lists this wallet as an approver: the ones this
   * browser created first (newest first), then ones someone else created.
   */
  myPayrolls: async (w: BrowserWallet | null): Promise<Payroll[]> => {
    if (demoMode)
      return [EXAMPLE_PAYROLL];
    if (!w || !record) return [];
    const pots = await contractFor(w).potsForMember(await myKeyHash(w));
    return orderPayrolls(pots, Object.keys(potNames())).map((p) => toPayroll(p, p.mine));
  },

  myPay: async (w: BrowserWallet | null): Promise<MyPay | null> => {
    if (demoMode)
      return { token: EX, payrollName: DEMO_TEAM, earned: $(3600), paid: $(2400), ready: $(1200), fee: $(6), feeBps: 50, feeAda: 1_180_000n, nextPayday: NOW - 23 * DAY + 28 * DAY, waitingForFunds: false, amount: $(1200), periodMs: 7 * DAY };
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
      amount: p.amount,
      periodMs: p.period,
      end: p.end ?? undefined,
    };
  },

  claim: async (w: BrowserWallet): Promise<string> => {
    await sameAccount(w);
    const c = contractFor(w);
    const [mine] = await c.potsForPayee(await w.getChangeAddress());
    if (!mine) throw new Error("This wallet isn't on a payroll.");
    const { built } = await c.claim(mine.pot.id, mine.index);
    return signSendConfirm(built, mine.pot.id);
  },

  /** PayDay's fee rate (basis points), read from the fee settings on chain. */
  feeBps: async (): Promise<number> => {
    if (demoMode || !record) return 50;
    return (await contractFor(null).feeSettings()).fee.feeBps;
  },

  /**
   * Payment history from public chain data: funding, pay collected and changes,
   * newest first. Your payrolls when signed in with one; else every payroll
   * (public receipts anyone can check).
   */
  /**
   * Payment history. An approver sees every payroll they approve for; a team
   * member who approves none sees only their own pay; signed out, nothing
   * (other teams' payments are public on chain, but not this screen's business).
   */
  history: async (w: BrowserWallet | null): Promise<{ items: Activity[]; scope: "team" | "mine" | "none" }> => {
    if (demoMode) return { items: EXAMPLE_HISTORY, scope: "team" };
    if (!record || !w) return { items: [], scope: "none" };
    const read = (list: { id: string; name: string; token: Token }[]) =>
      Promise.all(list.slice(0, 10).map((p) => payrollActivity((path) => chainGet(path), p, nameFor))).then((x) => x.flat().sort((a, b) => b.time - a.time));
    const team = await payday.myPayrolls(w);
    if (team.length > 0) return { items: await read(team), scope: "team" };
    const me = await myKeyHash(w);
    const paid = await contractFor(w).potsForPayee(await w.getChangeAddress());
    const list = [...new Map(paid.map(({ pot }) => [pot.id, { ...toPayroll(pot, false), name: potNames()[pot.id] ?? "Your team's payroll" }])).values()];
    const mine = (await read(list)).filter((a) => a.member !== null && keyHashOf(a.member) === me);
    return { items: mine, scope: "mine" };
  },
};
