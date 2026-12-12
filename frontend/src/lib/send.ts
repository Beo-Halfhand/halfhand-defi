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
import { refreshAll, confirming, unsure, until } from "./sync";
import { clearWatch, loadWatch, potRefOf, saveWatch, WATCH_KEY, watchUntilDecided, type Reading, type SpentInput, type Watch } from "./watch";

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

const codeOf = (e: unknown) => (e as { code?: unknown })?.code;

/** Start (or resume) watching an unclear send; the buttons stay off until it settles. */
export function watchUnclear(w: Watch, look: ChainLook, opts?: Parameters<typeof watchUntilDecided>[2]): Promise<void> {
  saveWatch(w);
  unsure(w.txHash);
  return watchUntilDecided(w, look.read, opts).then((verdict) => {
    // Another tab may have settled it and started a new one: only clear our own.
    if (loadWatch()?.txHash === w.txHash) clearWatch();
    refreshAll(verdict, { followUp: verdict === "landed" });
  });
}

export async function sendAndConfirm(built: Sendable, potId: string | null, look: ChainLook, opts?: { untilOpts?: Parameters<typeof until>[1]; watchOpts?: Parameters<typeof watchUntilDecided>[2] }): Promise<string> {
  await built.sign(); // a cancel here sends nothing and leaves the buttons as they were
  confirming(built.txHash);
  const unclear = (e: unknown): never => {
    void watchUnclear({ txHash: built.txHash, potId, potRef: potRefOf(built.inputs, potId), until: built.validity?.until ?? null, since: Date.now() }, look, opts?.watchOpts);
    throw e;
  };
  try {
    await built.submit();
  } catch (e) {
    if (codeOf(e) === "SUBMIT_FAILED") unclear(e);
    refreshAll(); // refused, or never handed over: nothing went out
    throw e;
  }
  try {
    await built.awaitInclusion();
  } catch (e) {
    if (codeOf(e) === "SCRIPT_FAILED") {
      refreshAll("scriptFailed");
      throw e;
    }
    unclear(e); // CONFIRM_TIMEOUT, CANNOT_OBSERVE, or the provider failing: it may still land
  }
  try {
    await until(() => look.shows(built.txHash), opts?.untilOpts);
  } finally {
    // Recorded: read everything now, then the payroll and the wallet a few more times.
    refreshAll(null, { followUp: true });
  }
  return built.txHash;
}

/** On load: a send this browser couldn't settle before keeps the buttons off until the chain does. */
export function resumeUnclear(look: ChainLook, opts?: Parameters<typeof watchUntilDecided>[2]): void {
  const w = loadWatch();
  if (w) void watchUnclear(w, look, opts);
}

/**
 * Another tab started or settled a watch: follow it here (buttons off, then
 * read again). If that tab closes first, the next load here resumes the watch.
 */
export function followOtherTabs(): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== WATCH_KEY) return;
    const w = loadWatch();
    if (w) unsure(w.txHash);
    else refreshAll();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
