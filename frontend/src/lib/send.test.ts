import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resumeUnclear, sendAndConfirm, type ChainLook, type Sendable } from "./send";
import { FOLLOW_UP_MS, refreshAll, syncState } from "./sync";
import { loadWatch, saveWatch, WATCH_KEY, type Reading } from "./watch";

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
