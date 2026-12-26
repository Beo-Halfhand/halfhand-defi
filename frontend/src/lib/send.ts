// Sign, send, and wait until the network has it: never "done" on the wallet's
// say-so. The money buttons go off as soon as the tx is signed, before it is
// sent, and stay off until the chain shows what happened:
//
// - sent and in a block: wait until the chain reads show the payroll at this
//   tx's output, then every screen reads again;
// - refused by the ledger (REJECTED) or never sent: nothing went out, buttons back on;
// - in a block but failed (SCRIPT_FAILED): settled, collateral used, buttons back on;
// - unclear (SUBMIT_FAILED, CONFIRM_TIMEOUT, CANNOT_OBSERVE, or the provider
//   failing while we wait): it may still land, so the buttons stay off and a
//   watch reads the chain until it settles (lib/watch.ts), across reloads.
import { refreshAll, confirming, unsure, until, type Outcome } from "./sync";
import { clearWatch, loadWatches, notesIn, OLD_WATCH_KEY, potRefOf, saveWatch, WATCH_KEY, watchUntilDecided, type Reading, type SpentInput, type Watch } from "./watch";

export type Sendable = {
  sign: () => Promise<unknown>;
  submit: () => Promise<unknown>;
  awaitInclusion: () => Promise<unknown>;
  txHash: string;
  validity?: { until?: number };
  inputs?: readonly SpentInput[];
};

export type ChainLook = {
  /** The chain reads show a payroll at an output of this tx. */
  shows: (txHash: string) => Promise<boolean>;
  /** Everything the watch needs to settle an unclear send. */
  read: (w: Watch) => Promise<Reading>;
};

/** How each payment this page waited for ended (null: another tab settled it). One still open, or never heard of, isn't in here. */
const settledAs = new Map<string, Outcome | null>();
export const settledOutcome = (txHash: string): Outcome | null | undefined => settledAs.get(txHash);
/** The payment an error of sendAndConfirm leaves open: it may still go through. Null: nothing is on its way. */
export const stillOpen = (e: unknown): string | null => (e as { openTx?: string } | null)?.openTx ?? null;

const codeOf = (e: unknown) => (e as { code?: unknown })?.code;

/**
 * The payments that keep this tab's money buttons off, until each is settled:
 * "sending" (sendAndConfirm has it), or "watching" (the chain is read for it:
 * this tab's own unclear send, or one another tab noted). One settling never
 * turns the buttons on while another is open.
 */
const open = new Map<string, "sending" | "watching">();
/** Of those, the ones this tab sent and got no clear answer for: it told somebody "it may still go through", so it has to say how that ended. */
const unanswered = new Set<string>();

function hold(txHash: string, as: "sending" | "watching") {
  settledAs.delete(txHash);
  open.set(txHash, as);
  (as === "sending" ? confirming : unsure)(txHash);
}

function release(txHash: string, outcome: Outcome | null = null, followUp = false) {
  if (!open.delete(txHash)) return;
  unanswered.delete(txHash);
  settledAs.set(txHash, outcome);
  refreshAll(outcome, { followUp });
  const next = [...open].at(-1);
  if (next) hold(...next);
}

/** Start (or resume) watching an unclear send; the buttons stay off until it settles. */
export async function watchUnclear(w: Watch, look: ChainLook, opts?: Parameters<typeof watchUntilDecided>[2]): Promise<void> {
  // A note that's there already stays as it is: writing it again could bring back one its own tab just cleared.
  if (!loadWatches().some((x) => x.txHash === w.txHash)) saveWatch(w);
  if (open.get(w.txHash) === "watching") return; // it has a reader already
  hold(w.txHash, "watching");
  const verdict = await watchUntilDecided(w, look.read, { ...opts, stopped: () => open.get(w.txHash) !== "watching" });
  if (open.get(w.txHash) !== "watching") return; // another tab settled it first
  clearWatch(w.txHash);
  release(w.txHash, verdict, verdict === "landed");
}

/**
 * `remember`: write the watch down before the payment is sent, not only when
 * its result is unclear. A tab closed halfway then finds it again on the next
 * load, and another open tab keeps its money buttons off meanwhile.
 */
export async function sendAndConfirm(built: Sendable, potId: string | null, look: ChainLook, opts?: { untilOpts?: Parameters<typeof until>[1]; watchOpts?: Parameters<typeof watchUntilDecided>[2]; remember?: boolean }): Promise<string> {
  await built.sign(); // a cancel here sends nothing and leaves the buttons as they were
  hold(built.txHash, "sending");
  const watch = (): Watch => ({ txHash: built.txHash, potId, potRef: potRefOf(built.inputs, potId), until: built.validity?.until ?? null, since: Date.now() });
  const settled = (outcome: Outcome | null = null, followUp = false) => {
    if (opts?.remember) clearWatch(built.txHash);
    release(built.txHash, outcome, followUp);
  };
  if (opts?.remember) saveWatch(watch());
  const unclear = (e: unknown): never => {
    unanswered.add(built.txHash);
    void watchUnclear(watch(), look, opts?.watchOpts);
    throw Object.assign(typeof e === "object" && e !== null ? e : new Error(String(e)), { openTx: built.txHash });
  };
  try {
    await built.submit();
  } catch (e) {
    if (codeOf(e) === "SUBMIT_FAILED") unclear(e);
    settled(); // refused, or never handed over: nothing went out
    throw e;
  }
  try {
    await built.awaitInclusion();
  } catch (e) {
    if (codeOf(e) === "SCRIPT_FAILED") {
      settled("scriptFailed");
      throw e;
    }
    unclear(e); // CONFIRM_TIMEOUT, CANNOT_OBSERVE, or the provider failing: it may still land
  }
  try {
    await until(() => look.shows(built.txHash), opts?.untilOpts);
  } finally {
    // Recorded: read everything now, then the payroll and the wallet a few more times.
    settled(null, true);
  }
  return built.txHash;
}

/** On load: a send this browser couldn't settle before keeps the buttons off until the chain does. */
export function resumeUnclear(look: ChainLook, opts?: Parameters<typeof watchUntilDecided>[2]): void {
  for (const w of loadWatches()) void watchUnclear(w, look, opts);
}

/**
 * Another tab noted or settled a payment: follow it here. This tab reads the
 * chain for it too, so it finds out even if the tab that sent it is closed. A
 * note taken out of the list was settled there: this tab stops waiting for it,
 * unless it sent that payment itself and never heard back. The note doesn't say
 * how it ended, so then this tab keeps reading until it can say so.
 * Anything else that makes a note disappear (site data cleared, storage that
 * never took it) says nothing about the payment: this tab keeps reading.
 */
export function followOtherTabs(look: ChainLook, opts?: Parameters<typeof watchUntilDecided>[2]): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== WATCH_KEY && e.key !== OLD_WATCH_KEY) return;
    const left = notesIn(e.newValue);
    // The old key held one note for all tabs: a new one there replaces the last without settling it.
    const tookOut = e.key === WATCH_KEY || left.length === 0 ? notesIn(e.oldValue).filter((w) => !left.some((x) => x.txHash === w.txHash)) : [];
    for (const { txHash } of tookOut) if (open.get(txHash) === "watching" && !unanswered.has(txHash)) release(txHash, null, true);
    for (const w of loadWatches()) if (!open.has(w.txHash)) void watchUnclear(w, look, opts);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** Tests only: a fresh page. */
export const forgetOpenSends = () => {
  open.clear();
  unanswered.clear();
  settledAs.clear();
};
