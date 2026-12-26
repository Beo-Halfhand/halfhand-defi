import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { followOtherTabs, forgetOpenSends, resumeUnclear, sendAndConfirm, settledOutcome, stillOpen, watchUnclear, type ChainLook, type Sendable } from "./send";
import { FOLLOW_UP_MS, refreshAll, syncState } from "./sync";
import { clearWatch, loadWatch, loadWatches, OLD_WATCH_KEY, saveWatch, WATCH_KEY, type Reading } from "./watch";

class MemStorage {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, String(v));
  removeItem = (k: string) => void this.m.delete(k);
}

const TX = "cd".repeat(32);
const POT = "pot-unit";
const planError = (code: string) => Object.assign(new Error(`mesh ${code}`), { name: "TxPlanError", code });

/** A built tx whose steps succeed unless told otherwise; records whether money buttons were off at submit. */
function built(over: Partial<Record<"sign" | "submit" | "awaitInclusion", () => Promise<unknown>>> = {}) {
  const seen = { pendingAtSubmit: null as string | null, submitted: false };
  const b: Sendable = {
    txHash: TX,
    validity: { until: 1_000_000 },
    inputs: [{ txHash: "0a".repeat(32), outputIndex: 0, value: { lovelace: 2_000_000n, [POT]: 1n } }],
    sign: over.sign ?? (async () => undefined),
    submit: async () => {
      seen.pendingAtSubmit = syncState().pending;
      seen.submitted = true;
      return over.submit ? over.submit() : undefined;
    },
    awaitInclusion: over.awaitInclusion ?? (async () => undefined),
  };
  return { b, seen };
}

/** Chain reads driven by the test: `answer` is what the next read returns. */
function chain(first: Partial<Reading> = {}) {
  const state = { answer: { tx: "missing", tipMs: 900_000, potAt: `${"0a".repeat(32)}#0`, potAtTx: false, ...first } as Reading, reads: 0 };
  const look: ChainLook = {
    shows: async () => true,
    read: async () => {
      state.reads++;
      return state.answer;
    },
  };
  return { look, state };
}

const opts = { untilOpts: { everyMs: 1, forMs: 10 }, watchOpts: { everyMs: 1, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } };

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemStorage());
  forgetOpenSends();
  refreshAll();
});
afterEach(() => vi.unstubAllGlobals());

describe("send: money buttons off from before submit until the chain settles it", () => {
  it("sets 'confirming' before submit, and releases after the chain shows it", async () => {
    const { b, seen } = built();
    const { look } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).resolves.toBe(TX);
    expect(seen.pendingAtSubmit).toBe(TX);
    expect(syncState()).toMatchObject({ pending: null, unsure: false, outcome: null });
    expect(loadWatch()).toBeNull();
  });

  it("a cancel in the wallet sends nothing and never locks", async () => {
    const { b, seen } = built({ sign: async () => Promise.reject({ code: 2, info: "user declined" }) });
    await expect(sendAndConfirm(b, POT, chain().look, opts)).rejects.toMatchObject({ code: 2 });
    expect(seen.submitted).toBe(false);
    expect(syncState().pending).toBeNull();
  });

  it("REJECTED: nothing went out, buttons back on, no watch", async () => {
    const { b } = built({ submit: async () => Promise.reject(planError("REJECTED")) });
    await expect(sendAndConfirm(b, POT, chain().look, opts)).rejects.toMatchObject({ code: "REJECTED" });
    expect(syncState()).toMatchObject({ pending: null, unsure: false });
    expect(loadWatch()).toBeNull();
  });

  it("SCRIPT_FAILED: settled (collateral used), buttons back on with that outcome, no watch", async () => {
    const { b } = built({ awaitInclusion: async () => Promise.reject(planError("SCRIPT_FAILED")) });
    await expect(sendAndConfirm(b, POT, chain().look, opts)).rejects.toMatchObject({ code: "SCRIPT_FAILED" });
    expect(syncState()).toMatchObject({ pending: null, outcome: "scriptFailed" });
    expect(loadWatch()).toBeNull();
  });

  it("CONFIRM_TIMEOUT: stays locked while not found; unlocks 'landed' when the chain shows it", async () => {
    const { b } = built({ awaitInclusion: async () => Promise.reject(planError("CONFIRM_TIMEOUT")) });
    const { look, state } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).rejects.toMatchObject({ code: "CONFIRM_TIMEOUT" });
    expect(syncState()).toMatchObject({ pending: TX, unsure: true });
    expect(loadWatch()).toMatchObject({ txHash: TX, potId: POT, potRef: `${"0a".repeat(32)}#0`, until: 1_000_000 });
    await vi.waitFor(() => expect(state.reads).toBeGreaterThan(3));
    expect(syncState()).toMatchObject({ pending: TX, unsure: true }); // still off: nothing settled it yet
    state.answer = { ...state.answer, tx: "valid" };
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
    expect(syncState().outcome).toBe("landed");
    expect(loadWatch()).toBeNull();
  });

  it("CONFIRM_TIMEOUT then the window closes unrecorded: unlocks 'gone' (two matching reads)", async () => {
    const { b } = built({ awaitInclusion: async () => Promise.reject(planError("CONFIRM_TIMEOUT")) });
    const { look, state } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).rejects.toThrow();
    state.answer = { ...state.answer, tipMs: 1_000_000 + 120_000 };
    const before = state.reads;
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
    expect(state.reads - before).toBeGreaterThanOrEqual(2);
    expect(syncState().outcome).toBe("gone");
  });

  it("CANNOT_OBSERVE: locked; another tx moved the payroll it spends, so it can't land: 'gone'", async () => {
    const { b } = built({ awaitInclusion: async () => Promise.reject(planError("CANNOT_OBSERVE")) });
    const { look, state } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).rejects.toMatchObject({ code: "CANNOT_OBSERVE" });
    expect(syncState().unsure).toBe(true);
    state.answer = { ...state.answer, potAt: `${"0b".repeat(32)}#0` };
    await vi.waitFor(() => expect(syncState().outcome).toBe("gone"));
  });

  it("SUBMIT_FAILED (outcome unknown): locked and watched, not released", async () => {
    const { b } = built({ submit: async () => Promise.reject(planError("SUBMIT_FAILED")) });
    const { look, state } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).rejects.toMatchObject({ code: "SUBMIT_FAILED" });
    expect(syncState()).toMatchObject({ pending: TX, unsure: true });
    state.answer = { ...state.answer, potAtTx: true };
    await vi.waitFor(() => expect(syncState().outcome).toBe("landed"));
  });

  it("a reload with an unsettled send keeps the buttons off until the chain settles it", async () => {
    saveWatch({ txHash: TX, potId: POT, potRef: null, until: 1_000_000, since: Date.now() });
    const { look, state } = chain();
    resumeUnclear(look, opts.watchOpts);
    expect(syncState()).toMatchObject({ pending: TX, unsure: true });
    await vi.waitFor(() => expect(state.reads).toBeGreaterThan(1));
    expect(syncState().pending).toBe(TX);
    state.answer = { ...state.answer, tx: "valid" };
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
    expect(localStorage.getItem(WATCH_KEY)).toBeNull();
  });
});

// Taking money out writes the watch down before sending: a tab closed halfway, or another open tab, knows about it.
describe("an unclear error names its payment, so a card can tell how that one ended", () => {
  const until = (ok: () => boolean) => vi.waitFor(() => expect(ok()).toBe(true));
  it("still open, then landed", async () => {
    const { look, state } = chain();
    const e = await sendAndConfirm(built({ submit: async () => Promise.reject(planError("SUBMIT_FAILED")) }).b, POT, look, opts).catch((x) => x);
    expect(e.code).toBe("SUBMIT_FAILED");
    expect(stillOpen(e)).toBe(TX);
    expect(settledOutcome(TX)).toBeUndefined();
    state.answer = { ...state.answer, tx: "valid" };
    await until(() => settledOutcome(TX) === "landed");
  });
  it("it can't go through any more: 'gone', also when the error was only a word", async () => {
    const { look } = chain({ potAt: `${"0b".repeat(32)}#0` });
    const e = await sendAndConfirm(built({ awaitInclusion: async () => Promise.reject("lost") }).b, POT, look, opts).catch((x) => x);
    expect(stillOpen(e)).toBe(TX);
    await until(() => settledOutcome(TX) === "gone");
  });
  it("cancelled in the wallet, or refused: nothing is on its way", async () => {
    for (const over of [{ sign: async () => Promise.reject({ code: 2 }) }, { submit: async () => Promise.reject(planError("REJECTED")) }])
      expect(stillOpen(await sendAndConfirm(built(over).b, POT, chain().look, opts).catch((x) => x))).toBeNull();
  });
});

describe("send with `remember`: a tab closed halfway finds the payment again", () => {
  const remember = { ...opts, remember: true };
  it("written down before it is sent, forgotten once it is recorded", async () => {
    let atSubmit: unknown = null;
    const { b } = built({ submit: async () => void (atSubmit = loadWatch()) });
    await sendAndConfirm(b, POT, chain().look, remember);
    expect(atSubmit).toMatchObject({ txHash: TX, potId: POT, potRef: `${"0a".repeat(32)}#0`, until: 1_000_000 });
    expect(loadWatch()).toBeNull();
  });
  it("without it nothing is written (every other action, as before)", async () => {
    let atSubmit: unknown = "unset";
    const { b } = built({ submit: async () => void (atSubmit = loadWatch()) });
    await sendAndConfirm(b, POT, chain().look, opts);
    expect(atSubmit).toBeNull();
  });
  it("refused, or refused by the contract: forgotten; cancelled in the wallet: never written", async () => {
    await expect(sendAndConfirm(built({ submit: async () => Promise.reject(planError("REJECTED")) }).b, POT, chain().look, remember)).rejects.toThrow();
    expect(loadWatch()).toBeNull();
    await expect(sendAndConfirm(built({ awaitInclusion: async () => Promise.reject(planError("SCRIPT_FAILED")) }).b, POT, chain().look, remember)).rejects.toThrow();
    expect(loadWatch()).toBeNull();
    await expect(sendAndConfirm(built({ sign: async () => Promise.reject({ code: 2 }) }).b, POT, chain().look, remember)).rejects.toMatchObject({ code: 2 });
    expect(loadWatch()).toBeNull();
  });
  it("another tab's note is left alone", async () => {
    const other = { txHash: "ef".repeat(32), potId: POT, potRef: null, until: 1, since: Date.now() };
    const { b } = built({ awaitInclusion: async () => saveWatch(other) });
    await sendAndConfirm(b, POT, chain().look, remember);
    expect(loadWatch()).toMatchObject({ txHash: other.txHash });
  });
});

// Outside review 12-25 (M1, M2): one note per payment, and every tab reads the chain for the ones it waits on.
describe("several tabs", () => {
  const A = "aa".repeat(32);
  const B = "bb".repeat(32);
  const note = (txHash: string) => ({ txHash, potId: POT, potRef: `${"0a".repeat(32)}#0`, until: 1_000_000, since: Date.now() });
  type Heard = { key: string | null; oldValue: string | null; newValue: string | null };
  const heard: ((e: Heard) => void)[] = [];
  const last = new Map<string, string | null>();
  /** The other tab wrote to localStorage: what the browser tells this one. */
  const fire = (key = WATCH_KEY) => {
    const newValue = localStorage.getItem(key);
    const e = { key, oldValue: last.get(key) ?? null, newValue };
    last.set(key, newValue);
    heard.forEach((l) => l(e));
  };
  beforeEach(() => {
    heard.length = 0;
    last.clear();
    vi.stubGlobal("window", { addEventListener: (_: string, l: (typeof heard)[number]) => heard.push(l), removeEventListener: () => undefined });
  });

  it("the tab that sent it is closed: this one finds out by itself and unlocks", async () => {
    const { look, state } = chain();
    followOtherTabs(look, opts.watchOpts);
    saveWatch(note(A));
    fire();
    expect(syncState()).toMatchObject({ pending: A, unsure: true });
    await vi.waitFor(() => expect(state.reads).toBeGreaterThan(2));
    expect(syncState().pending).toBe(A);
    state.answer = { ...state.answer, tx: "valid" };
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
    expect(loadWatches()).toEqual([]);
  });

  it("another tab's payment that comes and goes doesn't unlock this tab's own unclear one", async () => {
    const { look, state } = chain();
    followOtherTabs(look, opts.watchOpts);
    void watchUnclear(note(B), look, opts.watchOpts);
    saveWatch(note(A));
    fire();
    clearWatch(A);
    fire();
    expect(syncState()).toMatchObject({ pending: B, unsure: true });
    expect(loadWatches().map((w) => w.txHash)).toEqual([B]);
    state.answer = { ...state.answer, tx: "valid" };
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
  });

  it("another tab's note doesn't unlock this tab while it is sending", async () => {
    const { look } = chain();
    followOtherTabs(look, opts.watchOpts);
    let during: unknown;
    const { b } = built({
      submit: async () => {
        saveWatch(note(A));
        fire();
        clearWatch(A);
        fire();
        during = syncState().pending;
      },
    });
    await sendAndConfirm(b, POT, look, opts);
    expect(during).toBe(TX);
    expect(syncState().pending).toBeNull();
  });

  it("settled in the other tab: this one stops waiting at once", () => {
    const { look } = chain();
    followOtherTabs(look, opts.watchOpts);
    saveWatch(note(A));
    fire();
    clearWatch(A);
    fire();
    expect(syncState().pending).toBeNull();
  });

  for (const [ended, how] of [["landed", { tx: "valid" }], ["gone", { potAt: `${"0b".repeat(32)}#0` }]] as const)
    it(`this tab's answer got lost and the other tab settles it first: this one still finds out it's "${ended}"`, async () => {
      const { look, state } = chain();
      followOtherTabs(look, opts.watchOpts);
      await sendAndConfirm(built({ submit: async () => Promise.reject(planError("SUBMIT_FAILED")) }).b, POT, look, opts).catch(() => undefined);
      fire();
      clearWatch(TX);
      fire();
      expect(syncState()).toMatchObject({ pending: TX, unsure: true }); // still off: it hasn't seen how it ended
      state.answer = { ...state.answer, ...how };
      await vi.waitFor(() => expect(syncState().pending).toBeNull());
      expect(syncState().outcome).toBe(ended);
      expect(settledOutcome(TX)).toBe(ended);
      expect(loadWatches()).toEqual([]);
    });

  it("storage that refuses the note doesn't stop the payment or lock the tab", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => undefined, setItem: () => { throw new Error("QuotaExceededError"); } });
    const { b, seen } = built();
    await expect(sendAndConfirm(b, POT, chain().look, { ...opts, remember: true })).resolves.toBe(TX);
    expect(seen.submitted).toBe(true);
    expect(syncState().pending).toBeNull();
  });

  it("a note from before 12-25 (one bare note, its own key) is still read, followed and cleared", async () => {
    localStorage.setItem(OLD_WATCH_KEY, JSON.stringify(note(A)));
    const { look, state } = chain({ tx: "valid" });
    resumeUnclear(look, opts.watchOpts);
    expect(syncState().pending).toBe(A);
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
    expect(state.reads).toBeGreaterThan(0);
    expect(loadWatches()).toEqual([]);
    expect(localStorage.getItem(OLD_WATCH_KEY)).toBeNull();
  });

  it("an old-version tab's note that comes, is replaced or goes never unlocks this tab's own payment", () => {
    const { look } = chain();
    followOtherTabs(look, opts.watchOpts);
    void watchUnclear(note(B), look, opts.watchOpts);
    localStorage.setItem(OLD_WATCH_KEY, JSON.stringify(note(A)));
    fire(OLD_WATCH_KEY);
    localStorage.setItem(OLD_WATCH_KEY, JSON.stringify(note(TX)));
    fire(OLD_WATCH_KEY); // A was written over, not settled
    localStorage.removeItem(OLD_WATCH_KEY);
    fire(OLD_WATCH_KEY);
    expect([A, B]).toContain(syncState().pending);
    expect(loadWatches().map((w) => w.txHash)).toContain(B);
  });

  it("site data cleared in another tab says nothing about the payment: still off, then settled by reading", async () => {
    const { look, state } = chain();
    followOtherTabs(look, opts.watchOpts);
    void watchUnclear(note(B), look, opts.watchOpts);
    localStorage.removeItem(WATCH_KEY);
    heard.forEach((l) => l({ key: null, oldValue: null, newValue: null }));
    expect(syncState().pending).toBe(B);
    state.answer = { ...state.answer, tx: "valid" };
    await vi.waitFor(() => expect(syncState().pending).toBeNull());
  });

  it("storage never took this tab's note: another tab's writes don't unlock it", () => {
    const { look } = chain();
    followOtherTabs(look, opts.watchOpts);
    void watchUnclear(note(B), look, opts.watchOpts);
    localStorage.removeItem(WATCH_KEY); // as if it had been refused
    saveWatch(note(A));
    fire();
    clearWatch(A);
    fire();
    expect(syncState().pending).toBe(B);
  });
});

// BUG 4 (hand test 12-11): one read right after "recorded" isn't enough; the payroll and the wallet are read again after.
describe("send: a recorded transaction starts the follow-up reads; a refused one doesn't", () => {
  it("recorded: `fresh` keeps being bumped after sendAndConfirm returns", async () => {
    const { b } = built();
    const { look } = chain();
    await sendAndConfirm(b, POT, look, opts);
    const f = syncState().fresh;
    await new Promise((r) => setTimeout(r, FOLLOW_UP_MS[0] + 200));
    expect(syncState().fresh).toBeGreaterThan(f);
  }, 10_000);

  it("refused by the wallet's send: no follow-ups", async () => {
    const { b } = built({ submit: async () => Promise.reject(planError("REJECTED")) });
    const { look } = chain();
    await expect(sendAndConfirm(b, POT, look, opts)).rejects.toThrow();
    const f = syncState().fresh;
    await new Promise((r) => setTimeout(r, FOLLOW_UP_MS[0] + 200));
    expect(syncState().fresh).toBe(f);
  }, 10_000);
});
