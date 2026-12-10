// After a transaction: "confirming" while the network records it, then every
// screen (and the wallet balance) reads the chain again. One store for the
// whole app, so a claim on My pay also refreshes the Payroll card and the
// header, and no other money button can be pressed against stale state.
import { useSyncExternalStore } from "react";

export type SyncState = {
  /** The transaction being confirmed, or null. While set, money buttons are off. */
  pending: string | null;
  /** Bumped each time the chain should be read again. Screens reload on it. */
  version: number;
};

let state: SyncState = { pending: null, version: 0 };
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

/** The network accepted `txHash`; it isn't in what the app reads yet. */
export const confirming = (txHash: string) => set({ pending: txHash });
/** Read everything again (and stop confirming). */
export const refreshAll = () => set({ pending: null, version: state.version + 1 });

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
