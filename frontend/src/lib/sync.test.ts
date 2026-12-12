import { describe, expect, it } from "vitest";

import { afterEach, vi } from "vitest";

import { confirming, endWork, FOLLOW_UP_MS, newestOnly, readAgain, refreshAll, startWork, subscribe, syncState, unsure, until } from "./sync";

describe("sync: confirming, then every screen reads again", () => {
  it("confirming sets the pending tx; refreshAll clears it and bumps the version", () => {
    const seen: (string | null)[] = [];
    const stop = subscribe(() => seen.push(syncState().pending));
    const v = syncState().version;
    confirming("a1b2c3d4");
    expect(syncState().pending).toBe("a1b2c3d4");
    refreshAll();
    expect(syncState()).toEqual({ pending: null, unsure: false, version: v + 1, outcome: null, working: false, fresh: syncState().fresh });
    expect(seen).toEqual(["a1b2c3d4", null]);
    stop();
  });

  it("unsure keeps the tx pending and flags it; refreshAll with an outcome clears both", () => {
    unsure("a1b2c3d4");
    expect(syncState()).toMatchObject({ pending: "a1b2c3d4", unsure: true });
    refreshAll("gone");
    expect(syncState()).toMatchObject({ pending: null, unsure: false, outcome: "gone" });
    confirming("ffff");
    expect(syncState().outcome).toBeNull();
    refreshAll();
  });

  it("until: asks again until the chain shows it, treating errors as not yet", async () => {
    let t = 0;
    const answers = [false, "boom", false, true];
    let asked = 0;
    const ok = await until(
      async () => {
        const a = answers[asked++];
        if (a === "boom") throw new Error("provider 503");
        return a as boolean;
      },
      { everyMs: 1000, forMs: 60_000, sleep: async (ms) => void (t += ms), now: () => t },
    );
    expect(ok).toBe(true);
    expect(asked).toBe(4);
    expect(t).toBe(3000);
  });

  it("until: gives up after forMs and says so (the screens still read again)", async () => {
    let t = 0;
    const ok = await until(async () => false, { everyMs: 2000, forMs: 10_000, sleep: async (ms) => void (t += ms), now: () => t });
    expect(ok).toBe(false);
    expect(t).toBe(10_000);
  });
});

// The gap before signing: `pending` is set only once the wallet has signed, so
// while one card's wallet popup was open another card's Collect still worked.
describe("one money action at a time, from before it is built", () => {
  it("startWork takes the slot once; a second action is refused until endWork", () => {
    expect(startWork()).toBe(true);
    expect(syncState().working).toBe(true);
    expect(startWork()).toBe(false);
    endWork();
    expect(syncState().working).toBe(false);
    expect(startWork()).toBe(true);
    endWork();
  });
});

// A screen that reads more than once (Refresh, another wallet, a new period):
// a slow older read that finishes last must not replace the newer one.
describe("newestOnly: only the newest read sets the screen", () => {
  it("an older read finishing after a newer one is dropped", async () => {
    const reads = newestOnly();
    const shown: string[] = [];
    const read = (what: string, ms: number) => {
      const newest = reads.start();
      return new Promise<void>((r) => setTimeout(r, ms)).then(() => {
        if (newest()) shown.push(what);
      });
    };
    await Promise.all([read("old wallet's history", 30), read("new wallet's history", 5)]);
    expect(shown).toEqual(["new wallet's history"]);
  });
  it("after stop (the screen went away) no read sets anything", async () => {
    const reads = newestOnly();
    const newest = reads.start();
    reads.stop();
    expect(newest()).toBe(false);
  });
});

// Hand test 12-11 (BUG 4): after a confirmed Add funds the Balance tile, and
// after a collect the "Signed in" line, stayed stale until a page reload.
describe("sync: after a recorded transaction, the payroll and the wallet are read again a few times", () => {
  afterEach(() => vi.useRealTimers());

  it("refreshAll with followUp bumps `fresh` at each follow-up time, and never the whole-history `version`", () => {
    vi.useFakeTimers();
    const v0 = syncState().version;
    const f0 = syncState().fresh;
    refreshAll(null, { followUp: true });
    expect(syncState().version).toBe(v0 + 1);
    let last = 0;
    FOLLOW_UP_MS.forEach((ms, i) => {
      vi.advanceTimersByTime(ms - last);
      last = ms;
      expect(syncState().fresh).toBe(f0 + i + 1);
    });
    vi.advanceTimersByTime(600_000);
    expect(syncState().fresh).toBe(f0 + FOLLOW_UP_MS.length);
    expect(syncState().version).toBe(v0 + 1);
  });

  it("a second recorded transaction restarts the follow-ups instead of stacking them", () => {
    vi.useFakeTimers();
    const f0 = syncState().fresh;
    refreshAll(null, { followUp: true });
    vi.advanceTimersByTime(FOLLOW_UP_MS[0]);
    refreshAll(null, { followUp: true });
    vi.advanceTimersByTime(600_000);
    expect(syncState().fresh).toBe(f0 + 1 + FOLLOW_UP_MS.length);
  });

  it("readAgain (the Refresh line) bumps `fresh` once, now", () => {
    const f0 = syncState().fresh;
    readAgain();
    expect(syncState().fresh).toBe(f0 + 1);
  });
});
