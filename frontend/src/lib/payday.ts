import type { BrowserWallet } from "@meshsdk/core";

// The screens talk to Payday only through this module. Until the on-chain
// blueprint exists, `contractsReady` is false and each action explains that
// instead of building a transaction.

export type Payee = {
  address: string;
  /** Pay per period, in lovelace. */
  amountPerPeriod: bigint;
  periodDays: number;
  /** Unix ms. */
  start: number;
};

export type TreasuryDraft = {
  name: string;
  signers: string[];
  quorum: number;
};

export type Earnings = {
  earned: bigint;
  claimed: bigint;
  claimable: bigint;
  /** Protocol fee taken from the next claim, in lovelace. */
  fee: bigint;
  feeBps: number;
};

export type ActivityItem = {
  txHash: string;
  kind: "claim" | "fee" | "top-up" | "create" | "payee";
  lovelace: bigint;
  time: number;
};

export const contractsReady = false;

const notYet = () =>
  Promise.reject(new Error("Payday's contracts aren't deployed to Preprod yet. This button goes live once they are."));

export const payday = {
  createTreasury: (_w: BrowserWallet, _d: TreasuryDraft): Promise<string> => notYet(),
  addPayee: (_w: BrowserWallet, _p: Payee): Promise<string> => notYet(),
  topUp: (_w: BrowserWallet, _lovelace: bigint): Promise<string> => notYet(),
  earnings: async (_address: string): Promise<Earnings | null> => null,
  claim: (_w: BrowserWallet): Promise<string> => notYet(),
  activity: async (): Promise<ActivityItem[]> => [],
};
