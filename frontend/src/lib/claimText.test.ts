import { describe, expect, it } from "vitest";

import { adaText, adaToCollect, claimCostText, lowAdaText } from "./claimText";

describe("what a claim costs the payee", () => {
  it("says plainly that ADA from the payee's wallet goes to the fee address with a token fee", () => {
    const t = claimCostText({ ready: "$500.00", fee: "$2.50", feeBps: 50, feeUnits: 2_500_000n, feeAda: 1_038_710n });
    expect(t).toContain("You get the full $500.00.");
    expect(t).toContain("PayDay's 0.5% fee ($2.50) comes out of the payroll balance");
    expect(t).toContain("takes about 1.04 tADA from your wallet");
    expect(t).toContain("goes to PayDay's fee address with the fee");
    expect(t).not.toMatch(/paid by your team/);
  });

  it("on an ADA payroll with a small fee, names only what the fee lacks of the minimum", () => {
    const t = claimCostText({ ready: "100 ADA", fee: "0.5 ADA", feeBps: 50, feeUnits: 500_000n, feeAda: 349_070n });
    expect(t).toContain("takes about 0.35 tADA from your wallet");
  });

  it("adds no tADA line when the fee output needs nothing extra", () => {
    const t = claimCostText({ ready: "1,000 ADA", fee: "5 ADA", feeBps: 50, feeUnits: 5_000_000n, feeAda: 0n });
    expect(t).not.toContain("takes about");
    expect(t).toContain("network fee");
    expect(t).toContain("stays in it");
  });

  it("says when a claim carries no PayDay fee", () => {
    const t = claimCostText({ ready: "$0.10", fee: "$0.00", feeBps: 50, feeUnits: 0n, feeAda: 0n });
    expect(t).toContain("no PayDay fee on this payment");
    expect(t).not.toContain("takes about");
  });

  it("formats tADA to at most two decimals", () => {
    expect(adaText(1_038_710n)).toBe("1.04");
    expect(adaText(1_200_000n)).toBe("1.2");
    expect(adaText(1_000_000n)).toBe("1.0");
  });
});

describe("lowAdaText (a wallet with too little ADA is told before it presses Collect)", () => {
  it("says how much is needed and what the wallet has", () => {
    const t = lowAdaText(2_000_000n, 1_180_000n);
    expect(t).toContain("Collecting needs about 9 tADA in this wallet, and it has 2 tADA.");
    expect(t).toContain("collateral");
  });
  it("says nothing when there's enough, or the balance isn't known yet", () => {
    expect(lowAdaText(adaToCollect(1_180_000n), 1_180_000n)).toBeNull();
    expect(lowAdaText(50_000_000n, 0n)).toBeNull();
    expect(lowAdaText(null, 1_180_000n)).toBeNull();
  });
  it("sizes the payout's tADA without a fee output", () => {
    expect(adaToCollect(0n)).toBe(7_300_000n);
  });
});
