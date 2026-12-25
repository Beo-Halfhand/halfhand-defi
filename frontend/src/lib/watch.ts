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
  { everyMs = 10_000, giveUpMs = GIVE_UP_MS, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now, stopped = (): boolean => false } = {},
): Promise<Exclude<Verdict, "wait"> | "stillUnknown"> {
  let goneReads = 0;
  for (;;) {
    if (stopped()) return "stillUnknown"; // settled elsewhere: nobody waits for this answer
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
/** Every payment noted in this browser: a list, one note per payment. */
export const WATCH_KEY = "payday.unclearTxs";
/** Until 12-25: one bare note for all tabs. A tab from before then may still write it, so it is read, and never written. */
export const OLD_WATCH_KEY = "payday.unclearTx";

const isWatch = (w: unknown): w is Watch => {
  const x = w as Watch | null;
  return !!x && typeof x.txHash === "string" && /^[0-9a-f]{64}$/.test(x.txHash) && typeof x.since === "number";
};

/** The notes in one stored value (either key's). */
export function notesIn(text: string | null | undefined): Watch[] {
  try {
    const v = JSON.parse(text ?? "null") as unknown;
    return (Array.isArray(v) ? v : [v]).filter(isWatch);
  } catch {
    return [];
  }
}

const read = (key: string, store: Storage): Watch[] => {
  try {
    return notesIn(store.getItem(key));
  } catch {
    return []; // storage is off
  }
};

export function loadWatches(store: Storage = localStorage): Watch[] {
  const list = read(WATCH_KEY, store);
  return [...read(OLD_WATCH_KEY, store).filter((w) => !list.some((x) => x.txHash === w.txHash)), ...list];
}

/** The newest note, or null. */
export const loadWatch = (store: Storage = localStorage): Watch | null => loadWatches(store).at(-1) ?? null;

function write(list: Watch[], store: Storage) {
  try {
    if (list.length === 0) store.removeItem(WATCH_KEY);
    else store.setItem(WATCH_KEY, JSON.stringify(list));
  } catch {
    /* storage is full or off: this tab still knows, only a reload or another tab won't */
  }
}

export function saveWatch(w: Watch, store: Storage = localStorage) {
  write([...read(WATCH_KEY, store).filter((x) => x.txHash !== w.txHash), w], store);
}

/** This payment is settled: drop its note, and only its. */
export function clearWatch(txHash: string, store: Storage = localStorage) {
  const list = read(WATCH_KEY, store);
  if (list.some((x) => x.txHash === txHash)) write(list.filter((x) => x.txHash !== txHash), store);
  if (read(OLD_WATCH_KEY, store).some((x) => x.txHash === txHash)) store.removeItem(OLD_WATCH_KEY);
}

/** An input as Mesh 2's BuiltTx lists it: the output it spends, flat, with its value by unit. */
export type SpentInput = { txHash: string; outputIndex: number; value: Readonly<Record<string, unknown>> };

/** The payroll output a built tx spends: the input holding the payroll's NFT (its unit is the payroll id). */
export function potRefOf(inputs: readonly SpentInput[] | undefined, potId: string | null): string | null {
  if (!potId || !inputs) return null;
  const u = inputs.find((x) => Object.prototype.hasOwnProperty.call(x.value, potId));
  return u ? `${u.txHash}#${u.outputIndex}` : null;
}
