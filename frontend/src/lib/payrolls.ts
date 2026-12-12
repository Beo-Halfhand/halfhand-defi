// Which payroll the Payroll screen shows, and when funding needs a second look.
// Pure functions, no browser state: lib/payday.ts feeds them.
//
// Anyone can create a pot that lists you as an approver. The app shows a pot
// this browser created by default; any other pot is labelled, shows every
// approver's address, and must be confirmed before you add money to it,
// because its other approvers can move money out.
import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { earned, owed, type Payee } from "payday-off-chain";

export const NOT_MINE_LABEL = "Someone added you as an approver";

/**
 * An approver's key as a preprod address with no stake part: the address
 * cardano-cli builds from that key. A wallet with a stake key shows a longer
 * address for the same key; the part that signs is the same.
 */
export const approverAddress = (keyHash: string): string => serializeAddressObj(pubKeyAddress(keyHash), 0);

/**
 * How an approver is shown: the contract stores only their signing key, so
 * show the address someone actually entered or connected with that key (a
 * base address, stake part included), else the key's plain address.
 */
export function approverShown(keyHash: string, known: (string | null | undefined)[]): string {
  for (const a of known) {
    if (!a) continue;
    try {
      if (keyOf(a) === keyHash) return a;
    } catch {
      /* not an address: skip */
    }
  }
  return approverAddress(keyHash);
}

/** The signing key of an address, to compare approvers with the connected wallet. */
export const keyOf = (address: string): string => deserializeAddress(address).pubKeyHash;

/**
 * Who a wallet address pays: its signing key, which is what the contract
 * matches a payee on. The same key with and without a stake part is one
 * wallet. An address with no signing key (or not an address) stands for itself.
 */
export function walletKey(address: string): string {
  const a = address.trim();
  try {
    return keyOf(a) || a;
  } catch {
    return a;
  }
}

/**
 * My pay's "paid ahead of you": people listed before `index` who can still
 * collect first. That's anyone owed pay now, still being paid, or stopped with
 * a payday still to come before the stop (a stop can be set ahead; Stop pay's
 * own is 10 minutes ahead (the tx's upper bound), and counts only if a payday falls in it).
 * Not this wallet's own earlier place on the same payroll.
 */
export function aheadOfYou(payees: Payee[], index: number, now: number): number {
  const me = walletKey(payees[index].address);
  const canCollect = (x: Payee) => x.end === null || owed(x, now) > 0n || earned(x, x.end) > earned(x, now);
  return payees.slice(0, index).filter((x) => walletKey(x.address) !== me && canCollect(x)).length;
}

/**
 * Pots this browser created first, newest first (`createdIds` is in creation
 * order), then pots someone else created, in the order they were found.
 */
export function orderPayrolls<T extends { id: string }>(pots: T[], createdIds: string[]): (T & { mine: boolean })[] {
  const rank = new Map(createdIds.map((id, i) => [id, i]));
  const mine = pots.filter((p) => rank.has(p.id)).sort((a, b) => rank.get(b.id)! - rank.get(a.id)!);
  const others = pots.filter((p) => !rank.has(p.id));
  return [...mine.map((p) => ({ ...p, mine: true })), ...others.map((p) => ({ ...p, mine: false }))];
}

/** The payroll shown when the screen opens: the newest one this browser created, never someone else's. */
export function defaultPayrollId(list: { id: string; mine: boolean }[]): string | null {
  return list.find((p) => p.mine)?.id ?? null;
}

/** Why funding must wait, or null. A payroll you didn't create needs your explicit OK. */
export function fundBlocked(payroll: { mine: boolean } | null, confirmedNotMine: boolean): string | null {
  if (!payroll) return "Set up your payroll first.";
  if (!payroll.mine && !confirmedNotMine)
    return "You didn't create this payroll. Check its approvers above: they can move money out of it. Tick the box to add funds anyway.";
  return null;
}

/**
 * The token to read Fund and Add person amounts in: the open payroll's, never
 * the Set up form's chooser (which can show beside someone else's payroll).
 */
export const actionToken = <T,>(payroll: { token: T } | null, chosen: T): T => (payroll ? payroll.token : chosen);

/**
 * Labels that tell payrolls apart (the header picker, My pay): the same name
 * twice reads "Name", "Name (2)". Names are never wallet addresses.
 */
export function distinctNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return k === 1 ? n : `${n} (${k})`;
  });
}

/** What the header picker shows for each payroll: its team name, or the stranger label. */
export const pickerLabels = (list: { name: string; mine: boolean }[]): string[] => distinctNames(list.map((p) => (p.mine ? p.name : NOT_MINE_LABEL)));
