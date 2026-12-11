// After a transaction: "confirming" while the network records it, then every
// screen (and the wallet balance) reads the chain again. One store for the
// whole app, so a claim on My pay also refreshes the Payroll card and the
// header, and no other money button can be pressed against stale state.
import { useSyncExternalStore } from "react";

/** How an unclear send ended, once the chain showed it (lib/watch.ts). */
export type Outcome = "landed" | "gone" | "scriptFailed" | "stillUnknown";

export type SyncState = {
  /** The transaction being confirmed, or null. While set, money buttons are off. */
  pending: string | null;
  /** The send's result was unclear (it may or may not land): the app is reading the chain to find out. */
  unsure: boolean;
  /** Bumped each time the chain should be read again. Screens reload on it. */
  version: number;
  /** What the last unclear send turned out to be, until the next action. */
  outcome: Outcome | null;
};

let state: SyncState = { pending: null, unsure: false, version: 0, outcome: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<SyncState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};

export const syncState = (): SyncState => state;
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useSync = (): SyncState => useSyncExternalStore(subscribe, syncState);

/** `txHash` is signed and being sent; it isn't in what the app reads yet. Money buttons go off. */
export const confirming = (txHash: string) => set({ pending: txHash, unsure: false, outcome: null });
/** The send's result is unclear: keep the buttons off while the chain is read. */
export const unsure = (txHash: string) => set({ pending: txHash, unsure: true, outcome: null });
/** Read everything again (and stop confirming), with how an unclear send ended, if it was one. */
export const refreshAll = (outcome: Outcome | null = null) => set({ pending: null, unsure: false, version: state.version + 1, outcome });

/**
 * Ask `check` every `everyMs` until it says yes or `forMs` runs out.
 * Errors count as "not yet". Resolves whether it ever said yes.
 */
export async function until(
  check: () => Promise<boolean>,
  { everyMs = 2_000, forMs = 180_000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now } = {},
): Promise<boolean> {
  const end = now() + forMs;
  for (;;) {
    try {
      if (await check()) return true;
    } catch {
      /* the provider hiccuped: ask again */
    }
    if (now() >= end) return false;
    await sleep(everyMs);
  }
}
