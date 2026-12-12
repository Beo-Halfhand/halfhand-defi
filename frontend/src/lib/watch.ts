// After an unclear send (SUBMIT_FAILED, CONFIRM_TIMEOUT, CANNOT_OBSERVE), the
// transaction may still land. The money buttons stay off until chain reads
// settle it one way or the other:
//
// - landed: the tx is in a block (valid), or a payroll sits at its output;
// - scriptFailed: it is in a block marked failed (collateral taken, nothing else moved);
// - gone: it can never land, because the payroll output it spends now sits at
//   another transaction's output, or the chain's tip has passed its upper
//   validity bound. "gone" needs two matching reads in a row, so one lagging
//   read can't turn the buttons back on.
//
// The watch is kept in localStorage, so a reload or a second tab keeps the
// buttons off too. Nothing here sends anything: it only reads.
import { TX_WINDOW_MS } from "./txWindow";

export type Watch = {
  txHash: string;
  /** The payroll the tx acts on (its NFT unit), or creates. */
  potId: string | null;
  /** "txHash#index" of the payroll output the tx spends; null when it spends none (set up). */
  potRef: string | null;
  /** POSIX ms of the tx's upper validity bound, if it has one. */
  until: number | null;
  /** When the watch started (local ms). */
  since: number;
};

export type Reading = {
  /** The tx as the provider finds it. */
  tx: "valid" | "invalid" | "missing";
  /** POSIX ms of the chain's latest block, or null if unknown. */
  tipMs: number | null;
  /** "txHash#index" where the payroll sits now, or null if not found / no payroll. */
  potAt: string | null;
  /** Some payroll sits at an output of this tx. */
  potAtTx: boolean;
};

export type Verdict = "landed" | "scriptFailed" | "gone" | "wait";

/** Slots start on whole seconds and blocks come every ~20 s: wait a little past the bound. */
export const TIP_MARGIN_MS = 60_000;
/**
 * The longest an unclear send can take to settle, in whole minutes, as the
 * screen says it: the tx's window (TX_WINDOW_MS, from when it was built), the
 * margin past it, and two reads to be sure. A send that lands settles sooner.
 */
export const UNCLEAR_MAX_MINUTES = Math.ceil((TX_WINDOW_MS + TIP_MARGIN_MS) / 60_000) + 1;
/** Give up (and say so) after this long; every Payday tx's window is long closed by then. */
export const GIVE_UP_MS = 6 * 3_600_000;

export function decide(w: Watch, r: Reading): Verdict {
  if (r.tx === "invalid") return "scriptFailed";
  if (r.tx === "valid" || r.potAtTx) return "landed";
  if (w.potRef && r.potAt && r.potAt !== w.potRef) return "gone"; // its input was spent by another tx
  if (w.until !== null && r.tipMs !== null && r.tipMs > w.until + TIP_MARGIN_MS) return "gone";
  return "wait";
}

/**
 * Read until the chain settles it. Read errors count as "wait". Resolves the
 * verdict, or "stillUnknown" after `giveUpMs` from `w.since`.
 */
export async function watchUntilDecided(
  w: Watch,
  read: (w: Watch) => Promise<Reading>,
  { everyMs = 10_000, giveUpMs = GIVE_UP_MS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now } = {},
): Promise<Exclude<Verdict, "wait"> | "stillUnknown"> {
  let goneReads = 0;
  for (;;) {
    let v: Verdict = "wait";
    try {
      v = decide(w, await read(w));
    } catch {
      /* the provider hiccuped: ask again */
    }
    if (v === "landed" || v === "scriptFailed") return v;
    goneReads = v === "gone" ? goneReads + 1 : 0;
    if (goneReads >= 2) return "gone";
    if (now() - w.since >= giveUpMs) return "stillUnknown";
    await sleep(everyMs);
  }
}

// ---- persistence (this browser, every tab) ----
export const WATCH_KEY = "payday.unclearTx";

export function saveWatch(w: Watch, store: Storage = localStorage) {
  store.setItem(WATCH_KEY, JSON.stringify(w));
}

export function loadWatch(store: Storage = localStorage): Watch | null {
  try {
    const w = JSON.parse(store.getItem(WATCH_KEY) ?? "null") as Watch | null;
    return w && typeof w.txHash === "string" && /^[0-9a-f]{64}$/.test(w.txHash) && typeof w.since === "number" ? w : null;
  } catch {
    return null;
  }
}

export function clearWatch(store: Storage = localStorage) {
  store.removeItem(WATCH_KEY);
}

/** An input as Mesh 2's BuiltTx lists it: the output it spends, flat, with its value by unit. */
export type SpentInput = { txHash: string; outputIndex: number; value: Readonly<Record<string, unknown>> };

/** The payroll output a built tx spends: the input holding the payroll's NFT (its unit is the payroll id). */
export function potRefOf(inputs: readonly SpentInput[] | undefined, potId: string | null): string | null {
  if (!potId || !inputs) return null;
  const u = inputs.find((x) => Object.prototype.hasOwnProperty.call(x.value, potId));
  return u ? `${u.txHash}#${u.outputIndex}` : null;
}
