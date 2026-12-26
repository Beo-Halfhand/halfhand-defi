import { customNetwork, type BrowserWallet, type NetworkInput } from "@meshsdk/core";
import { keyHashOf, owed, PaydayContract, withdrawable, type Pot } from "payday-off-chain";
import { TX_WINDOW_MS } from "./txWindow";

import { payrollActivity, worse, type ReadProblem } from "./activity";
import { chainGet, provider } from "./chain";
import { paced } from "./paced";
import { knownApproverAddresses, nameFor, rememberApproverAddresses, rememberName } from "./people";
import { setupPeopleError, toPayees, type NewPerson } from "./backpay";
import { withWalletCaughtUp, type Coin } from "./catchUp";
import { aheadOfYou, approverShown, distinctNames, fundBlocked, NOT_MINE_LABEL, orderPayrolls } from "./payrolls";
import { nextPayday as nextPaydayOf } from "./schedule";
import { followOtherTabs, resumeUnclear, sendAndConfirm, type ChainLook, type Sendable } from "./send";
import type { Activity } from "./records";
import { changedText, MOVED_PERSON_TEXT, MOVED_TEXT, NOT_APPROVER_TEXT, plainRefusal, refusedAsMoved, SPENT_TEXT, STRAY_TEXT, strayOutput, tooMuchText, twoSignaturesText } from "./takeOut";
import { followUpReads } from "./sync";
import { assertDecimals } from "./tokenCheck";
import { tokenByUnit, type Token } from "./tokens";
import { potRefOf } from "./watch";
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
  /** Where on chain this was read ("txHash#index"). Every change to a payroll moves it, so another place means something changed. */
  at: string;
};

export type MyPay = {
  /** Which payroll and which place on it: Collect pays from exactly this one. */
  payrollId: string;
  index: number;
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
  /**
   * People listed before you on this payroll who can still collect (still
   * paid, a stop still to come, or owed), not counting your own earlier place
   * on it. If its balance runs short, the contract pays them first.
   */
  aheadOfYou: number;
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

/** The wallet, unchanged except that `heard` hears each list of coins its getUtxos gives. */
function listing(wallet: BrowserWallet, heard: (coins: readonly Coin[]) => void): BrowserWallet {
  return new Proxy(wallet, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (prop !== "getUtxos") return value.bind(target);
      return async (...args: unknown[]) => {
        const coins = await value.apply(target, args);
        if (Array.isArray(coins)) heard(coins);
        return coins;
      };
    },
  });
}

function contractFor(wallet: BrowserWallet | null, leftOut?: (refs: string[]) => void, listed?: (coins: readonly Coin[]) => void): PaydayContract {
  if (!record) throw notLive();
  // Reading needs no wallet; any object with a change address will do until one connects.
  // The coins the wallet lists are heard too, so a short build can tell its kept coins from those left out (lib/catchUp.ts).
  const w = wallet ? (listed ? listing(wallet, listed) : wallet) : ({ getChangeAddress: async () => "" } as never);
  return new PaydayContract({
    provider,
    network: NETWORK,
    networkId: 0,
    wallet: w,
    record,
    // 10 minutes on Preprod; inside a devnet's short time horizon on a devnet build (lib/txWindow.ts).
    upperMs: TX_WINDOW_MS,
    // The contract builds only from coins the network confirms (off-chain payer.ts); say which were left out.
    onUnconfirmedUtxos: (refs) => {
      console.warn(`PayDay left out ${refs.length} coin(s) your wallet lists but the network doesn't have: ${refs.join(", ")}`);
      leftOut?.(refs);
    },
  });
}

/** How much of `unit` the chain holds at the wallet's addresses (not the wallet's own count). */
async function chainHolds(w: BrowserWallet, unit: string): Promise<bigint> {
  const used = await w.getUsedAddresses().catch(() => [] as string[]);
  const addresses = [...new Set([await w.getChangeAddress(), ...used])];
  let total = 0n;
  for (const a of addresses) for (const u of await provider.fetchAddressUTxOs(a)) for (const x of u.output.amount) if (x.unit === unit) total += BigInt(x.quantity);
  return total;
}

/**
 * Build a money action from the wallet's coins. If the wallet still lists
 * coins the last payment spent and that leaves it short while the chain holds
 * enough, read the wallet again before saying anything (lib/catchUp.ts).
 */
const fromWallet = <T>(w: BrowserWallet, build: (c: PaydayContract) => Promise<T>): Promise<T> =>
  withWalletCaughtUp((leftOut, listed) => build(contractFor(w, leftOut, listed)), (unit) => chainHolds(w, unit));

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

const signSendConfirm = (built: Sendable, potId: string | null, opts?: Parameters<typeof sendAndConfirm>[3]) => sendAndConfirm(built, potId, look, opts);

/** The library's own "too much" (contract.ts withdraw), in base units: never shown as it is. */
const OVER_LIMIT = /^You can take out up to \d+ right now/;

/** History reads, paced and retried (lib/paced.ts): one bucket for every read of the page's history. */
const historyGet = paced((path: string) => chainGet(path));

/** On load: keep the money buttons off while a send this browser couldn't settle is still open. */
export function resumeUnclearSends(): () => void {
  if (!record || demoMode) return () => undefined;
  resumeUnclear(look);
  return followOtherTabs(look);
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

const placeOf = (p: Pot) => `${p.utxo.input.txHash}#${p.utxo.input.outputIndex}`;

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
    at: placeOf(p),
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
    throw new Error(`This payroll needs ${needed} approvers to sign. The app signs with one wallet; use the off-chain library's sign({ signers }) for this payroll.`);
}

/**
 * Stop pay and Remove name a place on the payroll's list, and a removal moves
 * everyone after it up one. So the payroll is read again and the person looked
 * up by what doesn't change while they're on it; like Collect, the press then
 * reaches them wherever they are now, or nobody. Two entries that are alike in
 * all of it, on the page or on the chain, can only be told apart by place: then
 * the payroll must be exactly the one on the page (if one of the two is gone
 * since, the one left isn't necessarily the one pressed). The finished
 * transaction must spend the payroll that was looked at (the build reads it
 * once more).
 */
async function changePerson(w: BrowserWallet, payroll: Payroll, p: Person, build: (c: PaydayContract, index: number) => Promise<Sendable>): Promise<string> {
  const changed = () => plainRefusal("This payroll changed while you were looking. Nothing was sent. Reload the page, then try again.");
  oneApproverOnly(payroll.approvalsNeeded);
  await sameAccount(w);
  const pot = await contractFor(w).pot(payroll.id);
  const alike = (people: Person[]) => people.filter((x) => x.address === p.address && x.amount === p.amount && x.periodMs === p.periodMs && x.start === p.start);
  const spots = alike(toPayroll(pot, payroll.mine).people);
  if (spots.length === 0) throw plainRefusal(`${p.name?.trim() || "This person"} isn't on this payroll any more. Nothing was sent. Reload the page to see the team.`);
  if ((spots.length > 1 || alike(payroll.people).length > 1) && placeOf(pot) !== payroll.at) throw changed();
  const built = await fromWallet(w, (c) => build(c, spots.length === 1 ? spots[0].index : p.index));
  if (potRefOf(built.inputs, payroll.id) !== placeOf(pot)) throw changed();
  try {
    return await signSendConfirm(built, payroll.id);
  } catch (e) {
    const why = refusedAsMoved(e, placeOf(pot));
    if (!why) throw e;
    followUpReads(); // the other one may not be in a block yet: the list next to this message catches up
    throw plainRefusal(why === "payroll" ? MOVED_PERSON_TEXT : SPENT_TEXT);
  }
}

// ---- example data (demo mode only; never mixed with real data) ----
// A made-up team for screenshots and the pitch: Northwind Studio. Never real names or handles.
const DAY = 86_400_000;
const USD = tokenByUnit(__USDCX_UNIT__ || "demo");
const EX: Token = { ...USD, dollars: true, decimals: 6, ticker: USD.dollars ? USD.ticker : "pdUSD" };
// The second made-up team pays in USDM when this build offers it (its own decimals).
const EX2: Token = __USDM__ ? tokenByUnit(__USDM__.unit) : EX;
/** Dollars → base units of `t` (EX unless said). */
const $ = (d: number, t: Token = EX) => (BigInt(Math.round(d * 100)) * 10n ** BigInt(t.decimals)) / 100n;
const $2 = (d: number) => $(d, EX2);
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
  people: EXAMPLE_PEOPLE, mine: true, at: "",
};
// A second made-up team the same lead runs: shows the payroll picker and a person on two payrolls (Alex).
export const DEMO_TEAM_2 = "Lakeside Café";
const JORDAN = "addr_test1qdemo0jordan0lee0example0only0j3le";
const MAYA = "addr_test1qdemo0maya0ortiz0example0only0m5oz";
const DIEGO = "addr_test1qdemo0diego0alvarez0example0only0d7az";
const EXAMPLE_PAYROLL_2: Payroll = {
  id: "demo-2", name: DEMO_TEAM_2, token: EX2, balance: $2(5210),
  approvers: ["you"], approverAddresses: [DEMO_ADDRESS], approvalsNeeded: 1, mine: true, at: "",
  people: [
    { index: 0, address: JORDAN, name: "Jordan Lee", amount: $2(900), periodMs: 14 * DAY, start: NOW - 30 * DAY, paid: $2(900), owed: $2(900) },
    { index: 1, address: MAYA, name: "Maya Ortiz", amount: $2(650), periodMs: 7 * DAY, start: NOW - 16 * DAY, paid: $2(650), owed: $2(650) },
    { index: 2, address: DIEGO, name: "Diego Alvarez", amount: $2(1800), periodMs: 30 * DAY, start: NOW - 12 * DAY, paid: 0n, owed: 0n },
    { index: 3, address: ALEX, name: "Alex Rivera", amount: $2(400), periodMs: 14 * DAY, start: NOW - 15 * DAY, paid: 0n, owed: $2(400) },
  ],
};
const EXAMPLE_PAY: MyPay[] = [
  { payrollId: "demo", index: 0, token: EX, payrollName: DEMO_TEAM, earned: $(3600), paid: $(2400), ready: $(1200), fee: $(6), feeBps: 50, feeAda: 1_180_000n, nextPayday: NOW - 23 * DAY + 28 * DAY, waitingForFunds: false, aheadOfYou: 0, amount: $(1200), periodMs: 7 * DAY },
  { payrollId: "demo-2", index: 3, token: EX2, payrollName: DEMO_TEAM_2, earned: $2(400), paid: 0n, ready: $2(400), fee: $2(2), feeBps: 50, feeAda: 1_180_000n, nextPayday: NOW - 15 * DAY + 28 * DAY, waitingForFunds: false, aheadOfYou: 3, amount: $2(400), periodMs: 14 * DAY },
];
/** In demo mode, `?team=1` shows one payroll only (the one-team screenshots), on My pay too. */
const demoPayrolls = () => (new URLSearchParams(location.search).get("team") === "1" ? [EXAMPLE_PAYROLL] : [EXAMPLE_PAYROLL, EXAMPLE_PAYROLL_2]);

export const payday = {
  /** The connected wallet's ADA and dollars, read from the chain. */
  balance: async (w: BrowserWallet): Promise<Balance> => {
    if (demoMode || !record) return { lovelace: BigInt(await w.getLovelace()), dollars: 0n, usdm: 0n };
    return walletBalance(w, (a) => provider.fetchAddressUTxOs(a), __USDCX_UNIT__, __USDM__?.unit ?? "");
  },

  /** Set up a payroll; resolves once the chain shows it, with its id (to open it). */
  createPayroll: async (w: BrowserWallet, p: NewPayroll): Promise<{ txHash: string; payrollId: string }> => {
    oneApproverOnly(p.approvalsNeeded);
    await sameAccount(w);
    if (!p.token.unit) throw new Error(`${p.token.ticker} payroll isn't set up on this server yet (no ${p.token.id === "usdm" ? "USDM unit" : "USDCX_UNIT"}). Pick tADA, or ask the operator.`);
    await assertDecimals(p.token, chainGet);
    const me = await myKeyHash(w);
    const members = [...new Set(p.approvers.map(keyHashOf))];
    if (!members.includes(me)) throw new Error("Add yourself as an approver: you're the one signing this.");
    const unit = p.token.unit === "lovelace" ? { policy: "", name: "" } : { policy: p.token.unit.slice(0, 56), name: p.token.unit.slice(56) };
    const people = p.people ?? [];
    const peopleError = setupPeopleError(people);
    if (peopleError) throw new Error(peopleError);
    const { built, potId } = await fromWallet(w, (c) => c.createPot({ team: { members, threshold: p.approvalsNeeded }, unit, deposit: 0n, payees: toPayees(people), signers: [me] }));
    // Remember the names before sending: if the result is unclear and it lands
    // later, it still shows here as your payroll. A payroll that never lands
    // leaves an unused entry, which nothing reads.
    rememberPotName(potId, p.name);
    rememberApproverAddresses(p.approvers);
    for (const x of people) rememberName(x.address, x.name);
    return { txHash: await signSendConfirm(built, potId), payrollId: potId };
  },

  addPerson: async (w: BrowserWallet, payrollId: string, p: { address: string; amount: bigint; periodMs: number; start: number; approvalsNeeded: number; token: Token }) => {
    oneApproverOnly(p.approvalsNeeded);
    await assertDecimals(p.token, chainGet);
    await sameAccount(w);
    const built = await fromWallet(w, (c) => c.addPayee(payrollId, { address: p.address, amount: p.amount, period: p.periodMs, start: p.start }));
    return signSendConfirm(built, payrollId);
  },

  /** Add money. A payroll you didn't create is funded only with `confirmedNotMine`. */
  fund: async (w: BrowserWallet, payroll: Payroll, amount: bigint, confirmedNotMine = false) => {
    const blocked = fundBlocked(payroll, confirmedNotMine);
    if (blocked) throw new Error(blocked);
    await assertDecimals(payroll.token, chainGet);
    await sameAccount(w);
    return signSendConfirm(await fromWallet(w, (c) => c.topUp(payroll.id, amount)), payroll.id);
  },

  /** End someone's pay from now on. */
  stopPay: (w: BrowserWallet, payroll: Payroll, p: Person) => changePerson(w, payroll, p, (c, index) => c.cancelPayee(payroll.id, index)),

  /** Take someone off the payroll: stopped, and paid all they earned. */
  removePerson: (w: BrowserWallet, payroll: Payroll, p: Person) => changePerson(w, payroll, p, (c, index) => c.removePayee(payroll.id, index)),

  /**
   * Take money out (the contract's Withdraw): only an approver, never more than
   * the contract lets go right now, and only to the wallet that signs. The
   * payroll is read again first, so a payday or a collect since the screen was
   * drawn is counted; the finished transaction's outputs are checked before
   * the wallet is asked. It must spend the payroll exactly as `payroll` shows
   * it: the page said what stays and which payday runs short from that, so if
   * anything changed since, it is refused and the page shows the new numbers.
   */
  takeOut: async (w: BrowserWallet, payroll: Payroll, amount: bigint): Promise<string> => {
    await sameAccount(w);
    await assertDecimals(payroll.token, chainGet);
    const to = await w.getChangeAddress();
    const pot = await contractFor(w).pot(payroll.id);
    const { team, unit, payees } = pot.datum;
    if (!team.members.includes(keyHashOf(to))) throw plainRefusal(NOT_APPROVER_TEXT);
    if (team.threshold > 1) throw plainRefusal(twoSignaturesText(team.threshold));
    const now = Date.now();
    if (amount <= 0n || amount > withdrawable(payees, unit, pot.balance, now + TX_WINDOW_MS)) throw plainRefusal(tooMuchText(toPayroll(pot, payroll.mine), now));
    if (placeOf(pot) !== payroll.at) throw plainRefusal(changedText(toPayroll(pot, payroll.mine)));
    const built = await fromWallet(w, (c) => c.withdraw(payroll.id, amount, to)).catch(async (e) => {
      // The payroll is read once more to build: a payday or a collect in between leaves less to take.
      if (!OVER_LIMIT.test(String((e as Error)?.message))) throw e;
      throw plainRefusal(tooMuchText(toPayroll(await contractFor(w).pot(payroll.id), payroll.mine), Date.now()));
    });
    if (strayOutput(built.outputs, to, { address: record!.pot.address, id: payroll.id })) throw plainRefusal(STRAY_TEXT);
    const spends = potRefOf(built.inputs, payroll.id);
    // The build read the payroll once more: a change in between is caught here, before the wallet is asked.
    if (spends !== payroll.at) throw plainRefusal(changedText(toPayroll(await contractFor(w).pot(payroll.id), payroll.mine)));
    try {
      return await signSendConfirm(built, payroll.id, { remember: true });
    } catch (e) {
      const why = refusedAsMoved(e, spends);
      throw why ? plainRefusal(why === "payroll" ? MOVED_TEXT : SPENT_TEXT) : e;
    }
  },

  /**
   * Every payroll that lists this wallet as an approver: the ones this
   * browser created first (newest first), then ones someone else created.
   */
  myPayrolls: async (w: BrowserWallet | null): Promise<Payroll[]> => {
    if (demoMode) return demoPayrolls();
    if (!w || !record) return [];
    const pots = await contractFor(w).potsForMember(await myKeyHash(w));
    return orderPayrolls(pots, Object.keys(potNames())).map((p) => toPayroll(p, p.mine));
  },

  /**
   * My pay: every payroll this wallet is paid from (matched on its signing
   * key), each with its own amount ready and its own Collect. Sorted by name,
   * so the list doesn't reshuffle when a payroll moves on chain.
   */
  myPays: async (w: BrowserWallet | null): Promise<MyPay[]> => {
    if (demoMode) return EXAMPLE_PAY.filter((x) => demoPayrolls().some((p) => p.id === x.payrollId));
    if (!w || !record) return [];
    const c = contractFor(w);
    const spots = await c.potsForPayee(await w.getChangeAddress());
    if (spots.length === 0) return [];
    const names = potNames();
    const pays = await Promise.all(
      spots.map(async ({ pot, index }): Promise<MyPay> => {
        const q = await c.quote(pot.id, index);
        const p = pot.datum.payees[index];
        return {
          payrollId: pot.id,
          index,
          token: toPayroll(pot, false).token,
          payrollName: names[pot.id] ?? "Your team's payroll",
          earned: p.claimed + q.owed,
          paid: p.claimed,
          ready: q.amount,
          fee: q.fee,
          feeBps: q.feeConfig.feeBps,
          feeAda: q.feeAda,
          nextPayday: nextPaydayOf(p.start, p.period, Date.now(), p.end ?? undefined),
          waitingForFunds: q.short,
          aheadOfYou: aheadOfYou(pot.datum.payees, index, Date.now()),
          amount: p.amount,
          periodMs: p.period,
          end: p.end ?? undefined,
        };
      }),
    );
    pays.sort((a, b) => a.payrollName.localeCompare(b.payrollName) || a.payrollId.localeCompare(b.payrollId) || a.index - b.index);
    const labels = distinctNames(pays.map((x) => x.payrollName));
    return pays.map((x, i) => ({ ...x, payrollName: labels[i] }));
  },

  /**
   * Collect from one payroll. The place on it is read again from the chain
   * (someone removed from the list shifts the people after them), and must
   * still be this wallet's.
   */
  claim: async (w: BrowserWallet, payrollId: string, index: number): Promise<string> => {
    await sameAccount(w);
    const c = contractFor(w);
    const mine = (await c.potsForPayee(await w.getChangeAddress())).filter((x) => x.pot.id === payrollId);
    if (mine.length === 0) throw new Error("This wallet isn't on that payroll any more. Reload the page to see your pay.");
    const spot = mine.length === 1 ? mine[0] : mine.find((x) => x.index === index);
    if (!spot) throw new Error("This payroll changed while you were looking. Reload the page, then collect again.");
    const { built } = await fromWallet(w, (fresh) => fresh.claim(spot.pot.id, spot.index));
    return signSendConfirm(built, spot.pot.id);
  },

  /** PayDay's fee rate (basis points), read from the fee settings on chain. */
  feeBps: async (): Promise<number> => {
    if (demoMode || !record) return 50;
    return (await contractFor(null).feeSettings()).fee.feeBps;
  },

  /**
   * Payment history from public chain data: funding, pay collected and changes,
   * newest first, every transaction of every payroll (paged), or from `since`
   * (unix ms) on. An approver sees every payroll they approve for; a team
   * member who approves none sees only their own pay; signed out, nothing
   * (other teams' payments are public on chain, but not this screen's
   * business). `complete` is false if anything in the range couldn't be read;
   * `problem` says why (lib/activity.ts), and the list holds what was read.
   */
  history: async (
    w: BrowserWallet | null,
    opts: { since?: number } = {},
  ): Promise<{ items: Activity[]; scope: "team" | "mine" | "none"; complete: boolean; problem: ReadProblem | null }> => {
    if (demoMode) return { items: EXAMPLE_HISTORY, scope: "team", complete: true, problem: null };
    if (!record || !w) return { items: [], scope: "none", complete: true, problem: null };
    const read = async (list: { id: string; name: string; token: Token }[]) => {
      // One payroll at a time; each reads its own transactions a few at once.
      const all: Activity[] = [];
      let complete = true;
      let problem: ReadProblem | null = null;
      for (const p of list) {
        const r = await payrollActivity(historyGet, p, nameFor, { since: opts.since });
        all.push(...r.items);
        complete &&= r.complete;
        problem = worse(problem, r.problem);
        // The provider refused or kept failing: don't spend more requests on the rest now.
        if (r.problem && r.problem !== "missing" && r.problem !== "cap") {
          complete = false;
          break;
        }
      }
      return { items: all.sort((a, b) => b.time - a.time), complete, problem };
    };
    const team = await payday.myPayrolls(w);
    if (team.length > 0) return { ...(await read(team)), scope: "team" };
    const me = await myKeyHash(w);
    const paid = await contractFor(w).potsForPayee(await w.getChangeAddress());
    const list = [...new Map(paid.map(({ pot }) => [pot.id, { ...toPayroll(pot, false), name: potNames()[pot.id] ?? "Your team's payroll" }])).values()];
    const r = await read(list);
    return { items: r.items.filter((a) => a.member !== null && keyHashOf(a.member) === me), scope: "mine", complete: r.complete, problem: r.problem };
  },
};
