import { describe, expect, it } from "vitest";

import { UPPER_MS } from "payday-off-chain";

import { decide, potRefOf, TIP_MARGIN_MS, UNCLEAR_MAX_MINUTES, watchUntilDecided, type Reading, type Watch } from "./watch";

const TX = "ab".repeat(32);
const POT = "pot-unit";
const w = (over: Partial<Watch> = {}): Watch => ({ txHash: TX, potId: POT, potRef: "0a0a#0", until: 1_000_000, since: 0, ...over });
const r = (over: Partial<Reading> = {}): Reading => ({ tx: "missing", tipMs: 900_000, potAt: "0a0a#0", potAtTx: false, ...over });

describe("watch.decide: settle an unclear send only on what the chain shows", () => {
  it("in a block and valid: landed", () => expect(decide(w(), r({ tx: "valid" }))).toBe("landed"));
  it("a payroll sits at its output (pot reads ahead of tx lookup): landed", () => expect(decide(w(), r({ potAtTx: true }))).toBe("landed"));
  it("in a block, failed: scriptFailed", () => expect(decide(w(), r({ tx: "invalid" }))).toBe("scriptFailed"));
  it("the payroll output it spends moved to another tx: gone", () => expect(decide(w(), r({ potAt: "0b0b#0" }))).toBe("gone"));
  it("the tip passed its upper bound (plus margin): gone", () => expect(decide(w(), r({ tipMs: 1_000_000 + TIP_MARGIN_MS + 1 }))).toBe("gone"));
  it("the tip is past the bound but inside the margin: wait", () => expect(decide(w(), r({ tipMs: 1_000_000 + 1 }))).toBe("wait"));
  it("not found, input unspent, window open: wait", () => expect(decide(w(), r())).toBe("wait"));
  it("no upper bound and nothing moved: wait (never guesses)", () => expect(decide(w({ until: null }), r({ tipMs: 9e12 }))).toBe("wait"));
  it("unknown tip: wait", () => expect(decide(w(), r({ tipMs: null }))).toBe("wait"));
  it("set up (spends no payroll): only the bound can say gone", () => {
    expect(decide(w({ potRef: null }), r({ potAt: null }))).toBe("wait");
    expect(decide(w({ potRef: null }), r({ potAt: null, tipMs: 2_000_000 }))).toBe("gone");
  });
});

describe("a 10-minute window: can't tell yet until it closes (bot runs 32 and 37, 12-12)", () => {
  // A payment built at T carries an upper bound of T + 10 minutes. Unseen 3 minutes in,
  // it can still land (a 2-minute window would already be shut): keep the buttons off.
  const T = 1_797_016_303_000;
  const sent = w({ until: T + UPPER_MS, since: T });
  it("unseen after 3 minutes, input unspent: wait, not gone", () => expect(decide(sent, r({ tipMs: T + 3 * 60_000 }))).toBe("wait"));
  it("unseen just inside the window and its margin: wait", () => expect(decide(sent, r({ tipMs: T + UPPER_MS + TIP_MARGIN_MS }))).toBe("wait"));
  it("unseen once the newest block is past the window and its margin: gone", () => expect(decide(sent, r({ tipMs: T + UPPER_MS + TIP_MARGIN_MS + 1 }))).toBe("gone"));
  it("lands late in the window: landed", () => expect(decide(sent, r({ tx: "valid", tipMs: T + 9 * 60_000 }))).toBe("landed"));
  it("the screen promises an answer within 12 minutes, past the window, its margin and two reads", () => {
    expect(UNCLEAR_MAX_MINUTES).toBe(12);
    expect(UNCLEAR_MAX_MINUTES * 60_000).toBeGreaterThan(UPPER_MS + TIP_MARGIN_MS + 2 * 10_000);
  });
});

describe("watch.watchUntilDecided", () => {
  const fast = (t = { now: 0 }) => ({ everyMs: 10, sleep: async (ms: number) => void (t.now += ms), now: () => t.now });

  it("needs two 'gone' reads in a row; a 'wait' in between starts the count again", async () => {
    const reads = [r({ potAt: "0b0b#0" }), r(), r({ potAt: "0b0b#0" }), r({ potAt: "0b0b#0" })];
    let i = 0;
    expect(await watchUntilDecided(w(), async () => reads[i++], fast())).toBe("gone");
    expect(i).toBe(4);
  });

  it("read errors count as wait, then lands", async () => {
    let i = 0;
    const v = await watchUntilDecided(w(), async () => {
      if (i++ < 2) throw new Error("provider 503");
      return r({ tx: "valid" });
    }, fast());
    expect(v).toBe("landed");
  });

  it("gives up after giveUpMs with stillUnknown (buttons come back with a warning)", async () => {
    const t = { now: 0 };
    expect(await watchUntilDecided(w(), async () => r(), { ...fast(t), giveUpMs: 100 })).toBe("stillUnknown");
    expect(t.now).toBe(100);
  });
});

describe("watch.potRefOf", () => {
  it("finds the input holding the payroll's NFT", () => {
    const inputs = [
      { txHash: "11", outputIndex: 1, value: { lovelace: 5_000_000n } },
      { txHash: "22", outputIndex: 0, value: { lovelace: 2_000_000n, [POT]: 1n } },
    ];
    expect(potRefOf(inputs, POT)).toBe("22#0");
    expect(potRefOf(inputs, null)).toBeNull();
    expect(potRefOf(undefined, POT)).toBeNull();
  });
});
