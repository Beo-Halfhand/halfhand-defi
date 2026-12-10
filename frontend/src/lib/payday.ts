import type { BrowserWallet } from "@meshsdk/core";

import type { Token } from "./tokens";

// The screens talk to Payday only through this module, in plain terms:
// people, amounts, schedules, payments. The chain details (transaction id,
// contract address, explorer links) ride along for the "Details" view only.
//
// Until the off-chain bindings for the Payday contracts are wired in,
// `paymentsLive` is false and each action explains that instead of sending.

export type Person = {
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
};

export type NewPayroll = {
  name: string;
  token: Token;
  /** Wallet addresses of the people who approve payroll changes. */
  approvers: string[];
  approvalsNeeded: number;
};

export type Payroll = {
  name: string;
  token: Token;
  balance: bigint;
  approvers: string[];
  approvalsNeeded: number;
  people: Person[];
  /** Fee rate, in basis points (100 = 1%). */
  feeBps: number;
};

export type MyPay = {
  token: Token;
  payrollName: string;
  earned: bigint;
  paid: bigint;
  ready: bigint;
  /** Payday's fee on a claim of `ready`, paid by the team on top. */
  fee: bigint;
  feeBps: number;
  nextPayday: number | null;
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

export const paymentsLive = false;

/** `?demo` in the URL fills the screens with clearly labelled example data. */
export const demoMode = new URLSearchParams(location.search).has("demo");

const notYet = () =>
  Promise.reject(new Error("Payments aren't switched on yet. You can try every screen; nothing is sent."));

// ---- example data (demo mode only; never mixed with real data) ----
const DAY = 86_400_000;
const USD = { id: "usdcx", label: "US dollars (USDCx)", blurb: "", unit: "", decimals: 6, dollars: true } as Token;
const $ = (d: number) => BigInt(Math.round(d * 100)) * 10_000n;
const weekStart = Date.now() - 23 * DAY;
const EXAMPLE_PEOPLE: Person[] = [
  { address: "addr_test1example0mary", name: "Mary Okafor", amount: $(500), periodMs: 7 * DAY, start: weekStart, paid: $(1000) },
  { address: "addr_test1example0luis", name: "Luis Romero", amount: $(1200), periodMs: 14 * DAY, start: weekStart, paid: $(0) },
  { address: "addr_test1example0anneliese", name: "Anneliese Brandtner-Vasquez", amount: $(3150.5), periodMs: 30 * DAY, start: weekStart - 40 * DAY, paid: $(3150.5) },
];
const EXAMPLE_HISTORY: Payment[] = [
  { to: EXAMPLE_PEOPLE[0].address, toName: "Mary Okafor", amount: $(500), fee: $(5), token: USD, time: Date.now() - 2 * DAY, txHash: "" },
  { to: EXAMPLE_PEOPLE[2].address, toName: "Anneliese Brandtner-Vasquez", amount: $(3150.5), fee: $(31.5), token: USD, time: Date.now() - 9 * DAY, txHash: "" },
  { to: EXAMPLE_PEOPLE[0].address, toName: "Mary Okafor", amount: $(500), fee: $(5), token: USD, time: Date.now() - 9 * DAY, txHash: "" },
];

export const payday = {
  createPayroll: (_w: BrowserWallet, _p: NewPayroll): Promise<string> => notYet(),
  addPerson: (_w: BrowserWallet, _p: Omit<Person, "paid" | "end">): Promise<string> => notYet(),
  fund: (_w: BrowserWallet, _amount: bigint): Promise<string> => notYet(),
  myPayroll: async (_w: BrowserWallet | null): Promise<Payroll | null> =>
    demoMode
      ? { name: "Acme Studio payroll", token: USD, balance: $(8420), approvers: ["addr_test1example0you", "addr_test1example0sam"], approvalsNeeded: 2, people: EXAMPLE_PEOPLE, feeBps: 100 }
      : null,
  myPay: async (_address: string | null): Promise<MyPay | null> =>
    demoMode
      ? { token: USD, payrollName: "Acme Studio payroll", earned: $(1500), paid: $(1000), ready: $(500), fee: $(5), feeBps: 100, nextPayday: weekStart + 28 * DAY }
      : null,
  claim: (_w: BrowserWallet): Promise<string> => notYet(),
  history: async (): Promise<Payment[]> => (demoMode ? EXAMPLE_HISTORY : []),
};
