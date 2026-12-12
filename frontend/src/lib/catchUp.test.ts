import { describe, expect, it } from "vitest";

import { withWalletCaughtUp } from "./catchUp";
import { plainError } from "./errors";

const PDUSD = "1862f4e4" + "00".repeat(24) + "7064555344";
const short = (available: bigint, missing: bigint) =>
  Object.assign(new Error(`${missing} of ${PDUSD} are missing`), { code: "INSUFFICIENT_FUNDS", details: { unit: PDUSD, missing, required: available + missing, available } });

/** A wallet that lists the spent coin for `staleRounds` reads, then its new coins. */
function wallet(staleRounds: number) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    attempt: async (leftOut: (refs: string[]) => void) => {
      reads++;
      if (reads <= staleRounds) {
        leftOut(["aa".repeat(32) + "#0"]);
        throw short(0n, 5_000_000n);
      }
      return "built";
    },
  };
}
const noSleep = { waits: [3_000, 5_000, 8_000], sleep: async () => {} };

describe("a wallet that still lists the coins its last payment spent (Preprod bot, 12-12)", () => {
  it("reads the wallet again until it has caught up, then builds", async () => {
    const w = wallet(2);
    const slept: number[] = [];
    await expect(withWalletCaughtUp(w.attempt, async () => 90_000_000n, { ...noSleep, sleep: async (ms) => void slept.push(ms) })).resolves.toBe("built");
    expect(w.reads).toBe(3);
    expect(slept).toEqual([3_000, 5_000]);
  });

  it("says the wallet hasn't caught up, not that it has $0.00, if it never does", async () => {
    const w = wallet(99);
    const err = await withWalletCaughtUp(w.attempt, async () => 90_000_000n, noSleep).catch((e) => e);
    expect(w.reads).toBe(4);
    expect((err as { code?: string }).code).toBe("WALLET_BEHIND");
    expect(plainError(err)).toBe(
      "Your wallet hasn't caught up with your last payment yet: it still lists a coin that payment spent, so PayDay can't pay with it. Nothing was sent. Wait a minute for your wallet to update, then try again.",
    );
    expect(plainError(err)).not.toMatch(/\$0\.00/);
  });

  it("the chain is short too: says so at once, as before (no waiting)", async () => {
    const w = wallet(99);
    const err = await withWalletCaughtUp(w.attempt, async () => 1_000_000n, noSleep).catch((e) => e);
    expect(w.reads).toBe(1);
    expect((err as { code?: string }).code).toBe("INSUFFICIENT_FUNDS");
    expect(plainError(err)).toMatch(/doesn't have enough/);
  });

  it("a big payroll's own pdUSD doesn't count as the wallet's: still waits for the wallet", async () => {
    // Topping up a $1,000 payroll by $5: Mesh's "required" is $1,005 (the payroll's input brings $1,000); the wallet's part is $5.
    const big = Object.assign(new Error("x"), { code: "INSUFFICIENT_FUNDS", details: { unit: PDUSD, missing: 5_000_000n, required: 1_005_000_000n, available: 1_000_000_000n } });
    let reads = 0;
    const got = await withWalletCaughtUp(
      async (leftOut) => {
        if (++reads === 1) {
          leftOut(["cc".repeat(32) + "#0"]);
          throw big;
        }
        return "built";
      },
      async () => 90_000_000n,
      noSleep,
    );
    expect(got).toBe("built");
    expect(reads).toBe(2);
  });

  it("nothing left out: a short wallet is short, at once", async () => {
    let reads = 0;
    const err = await withWalletCaughtUp(
      async () => {
        reads++;
        throw short(1_000_000n, 4_000_000n);
      },
      async () => 90_000_000n,
      noSleep,
    ).catch((e) => e);
    expect(reads).toBe(1);
    expect((err as { code?: string }).code).toBe("INSUFFICIENT_FUNDS");
  });

  it("really short (review M2): 60 ADA on chain, needs 100, one spent coin listed: 'not enough' at once, no wait", async () => {
    // The wallet lists its 60 ADA coin (on chain, kept) and one coin its last payment spent (left out).
    // Mesh: required 100, available 60, missing 40. The chain's 60 is the kept coin itself: nothing beyond it to wait for.
    const live = { input: { txHash: "dd".repeat(32), outputIndex: 0 }, output: { amount: [{ unit: "lovelace", quantity: "60000000" }] } };
    const spent = { input: { txHash: "aa".repeat(32), outputIndex: 0 }, output: { amount: [{ unit: "lovelace", quantity: "50000000" }] } };
    const shortAda = Object.assign(new Error("40000000 of lovelace are missing"), {
      code: "INSUFFICIENT_FUNDS",
      details: { unit: "lovelace", missing: 40_000_000n, required: 100_000_000n, available: 60_000_000n },
    });
    let reads = 0;
    const slept: number[] = [];
    const err = await withWalletCaughtUp(
      async (leftOut, listed) => {
        reads++;
        listed?.([live, spent]);
        leftOut(["aa".repeat(32) + "#0"]);
        throw shortAda;
      },
      async () => 60_000_000n,
      { ...noSleep, sleep: async (ms) => void slept.push(ms) },
    ).catch((e) => e);
    expect(reads).toBe(1);
    expect(slept).toEqual([]);
    expect(err).toBe(shortAda);
    expect(plainError(err)).not.toMatch(/hasn't caught up/);
  });

  it("any other error goes straight through", async () => {
    let reads = 0;
    const boom = Object.assign(new Error("Provider returned 429"), { status: 429 });
    await expect(
      withWalletCaughtUp(
        async (leftOut) => {
          reads++;
          leftOut(["bb".repeat(32) + "#1"]);
          throw boom;
        },
        async () => 0n,
        noSleep,
      ),
    ).rejects.toBe(boom);
    expect(reads).toBe(1);
  });
});
