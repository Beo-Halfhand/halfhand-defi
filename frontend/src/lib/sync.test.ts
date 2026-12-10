import { describe, expect, it } from "vitest";

import { confirming, refreshAll, subscribe, syncState, until } from "./sync";

describe("sync: confirming, then every screen reads again", () => {
  it("confirming sets the pending tx; refreshAll clears it and bumps the version", () => {
    const seen: (string | null)[] = [];
    const stop = subscribe(() => seen.push(syncState().pending));
    const v = syncState().version;
    confirming("a1b2c3d4");
    expect(syncState().pending).toBe("a1b2c3d4");
    refreshAll();
    expect(syncState()).toEqual({ pending: null, version: v + 1 });
    expect(seen).toEqual(["a1b2c3d4", null]);
    stop();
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
