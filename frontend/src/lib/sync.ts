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
  /**
   * A money action is being built or is waiting in the wallet to be signed
   * (before `pending` can be set). While set, every other money button is off,
   * on every card and screen.
   */
  working: boolean;
  /**
   * Bumped to read the light things again (the open payroll, the wallet
   * balance, My pay) without the long Payment history read: the follow-up
   * reads after a confirmed action, and the Refresh line on the tiles.
   */
  fresh: number;
};

let state: SyncState = { pending: null, unsure: false, version: 0, outcome: null, working: false, fresh: 0 };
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
/**
 * Take the one money-action slot: false if another action holds it (its
 * wallet popup may be open). Taken before anything is built; give it back
 * with endWork when the action ends, however it ends (sent, cancelled, error).
 */
export function startWork(): boolean {
  if (state.working) return false;
  set({ working: true });
  return true;
}
export const endWork = () => set({ working: false });

/**
 * After a confirmed action, read the payroll and the wallet again a few more
 * times: a provider's address index can trail the block that recorded the
 * transaction, and one read right after it can come back with the old
 * balance (hand test 12-11: the Balance tile and the "Signed in" line
 * stayed stale until a page reload). Light reads only (`fresh`), never the
 * whole Payment history.
 */
export const FOLLOW_UP_MS = [3_000, 10_000, 25_000, 60_000];
let followUps: ReturnType<typeof setTimeout>[] = [];
export function followUpReads(delays: readonly number[] = FOLLOW_UP_MS) {
  for (const t of followUps) clearTimeout(t);
  followUps = delays.map((ms) => setTimeout(readAgain, ms));
}

/** Read the payroll, the wallet balance and My pay again now (the Refresh line). */
export const readAgain = () => set({ fresh: state.fresh + 1 });

/**
 * Read everything again (and stop confirming), with how an unclear send ended,
 * if it was one. `followUp`: a transaction was just recorded, so read the
 * light things again a few more times (FOLLOW_UP_MS).
 */
export function refreshAll(outcome: Outcome | null = null, { followUp = false }: { followUp?: boolean } = {}) {
  set({ pending: null, unsure: false, version: state.version + 1, outcome });
  if (followUp) followUpReads();
}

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

/**
 * For a screen that reads the chain more than once (Refresh, a wallet change,
 * a new filter): each `start()` gives that read a check that says whether it is
 * still the newest. An older read that finishes late must not set the screen.
 */
export function newestOnly() {
  let n = 0;
  return {
    start: () => {
      const mine = ++n;
      return () => mine === n;
    },
    /** No read in flight may set the screen any more (it went away). */
    stop: () => void n++,
  };
}
