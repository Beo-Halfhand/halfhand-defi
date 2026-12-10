import { describe, expect, it } from "vitest";

import { sumBalance, walletBalance } from "./wallet";

const PDUSD = "1862f4e4" + "00".repeat(24) + "7064555344";
const u = (amount: [string, string][]) => ({ output: { amount: amount.map(([unit, quantity]) => ({ unit, quantity })) } });

describe("wallet balance: what the chain holds, not the wallet's own count", () => {
  it("sums ADA and the payroll dollar, ignoring other tokens", () => {
    expect(sumBalance([u([["lovelace", "5000000"]]), u([["lovelace", "9973496742"], [PDUSD, "700000000"], ["ab".repeat(30), "1"]])], PDUSD)).toEqual({
      lovelace: 9_978_496_742n,
      dollars: 700_000_000n,
    });
  });

  it("reads every address the wallet uses, once each", async () => {
    const read: string[] = [];
    const chain: Record<string, ReturnType<typeof u>[]> = { change: [u([["lovelace", "2000000"]])], old: [u([["lovelace", "3000000"]])] };
    const b = await walletBalance(
      { getChangeAddress: async () => "change", getUsedAddresses: async () => ["change", "old"] },
      async (a) => {
        read.push(a);
        return chain[a] ?? [];
      },
      PDUSD,
    );
    expect(b.lovelace).toBe(5_000_000n);
    expect(read).toEqual(["change", "old"]);
  });

  it("a wallet that can't list used addresses still reads its change address", async () => {
    const b = await walletBalance(
      { getChangeAddress: async () => "change", getUsedAddresses: async () => Promise.reject(new Error("not supported")) },
      async () => [u([["lovelace", "1000000"]])],
      PDUSD,
    );
    expect(b.lovelace).toBe(1_000_000n);
  });
});
