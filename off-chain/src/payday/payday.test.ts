import { minCoin, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { parsePotDatum, potDatumData, type Payee, type PotDatum } from "./data.js";
import { claimable, earned, protocolFee, reserve, withdrawable } from "./rules.js";
import { payOutput, potTokenName } from "./contract.js";

// Pure checks of the off-chain mirror of the on-chain rules: no chain needed.

const ADDR = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const payee = (over: Partial<Payee> = {}): Payee => ({
  address: ADDR, amount: 100n, start: 1000, period: 100, claimed: 0n, end: null, ...over,
});

describe("rules (mirror of on-chain/lib/payroll/rules.ak)", () => {
  it("counts whole periods only and stops at end", () => {
    expect(earned(payee(), 1099)).toBe(0n);
    expect(earned(payee(), 1100)).toBe(100n);
    expect(earned(payee(), 1350)).toBe(300n);
    expect(earned(payee({ end: 1250 }), 5000)).toBe(200n);
  });

  it("rounds the fee down, as the contract does", () => {
    expect(protocolFee(10_000n, 50)).toBe(50n);
    expect(protocolFee(19_999n, 50)).toBe(99n);
    expect(protocolFee(1n, 50)).toBe(0n);
  });

  it("reserves owed pay plus the fee at the 5% cap", () => {
    expect(reserve(payee(), 1300)).toBe(300n + 15n);
  });

  it("keeps earlier payees' pay when the pot is short (seniority)", () => {
    const ps = [payee(), payee()];
    // Pot holds 250: payee 0 owed 200 (+10 reserve), payee 1 can take only what's left.
    const q = claimable(ps, 1, 250n, 100, 1200, 1200);
    expect(q.owed).toBe(200n);
    expect(q.short).toBe(true);
    expect(q.amount + q.fee).toBeLessThanOrEqual(250n - 210n);
    // Payee 0 is never blocked by later payees.
    expect(claimable(ps, 0, 250n, 100, 1200, 1200).amount).toBe(200n);
  });

  it("refuses a partial claim that would owe no fee", () => {
    // 50 units at 1% owes 0.5 → 0 fee; only allowed when it settles everything.
    const q = claimable([payee({ amount: 1000n })], 0, 50n, 100, 1100, 1100);
    expect(q.amount).toBe(0n);
  });

  it("withdrawable leaves owed pay, capped fees and the 20 ADA floor", () => {
    const ps = [payee()];
    expect(withdrawable(ps, { policy: "", name: "" }, 30_000_000n, 1300)).toBe(30_000_000n - 315n - 20_000_000n);
    expect(withdrawable(ps, { policy: "aa".repeat(28), name: "00" }, 1000n, 1300)).toBe(685n);
  });
});

describe("data", () => {
  it("round-trips a pot datum through CBOR exactly", () => {
    const d: PotDatum = {
      team: { members: ["ab".repeat(28), "cd".repeat(28)], threshold: 2 },
      unit: { policy: "ef".repeat(28), name: "7064555344" },
      payees: [payee({ claimed: 300n, end: 9999 }), payee({ start: 5000 })],
    };
    const cbor = serializeData(potDatumData(d), "Mesh");
    const back = parsePotDatum(cbor, 0);
    expect(back).toEqual(d);
    expect(serializeData(potDatumData(back), "Mesh")).toBe(cbor);
  });

  it("names a pot from its seed like the validator does", () => {
    // blake2b-256 of 32 zero bytes ++ 0x0001
    expect(potTokenName("00".repeat(32), 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(potTokenName("00".repeat(32), 1)).not.toBe(potTokenName("00".repeat(32), 2));
  });
});

describe("launch record", () => {
  it("builds nothing from a launch that is still pending", async () => {
    const { PaydayContract } = await import("./contract.js");
    const record = {
      network: "preprod",
      status: "pending" as const,
      settings: { policyId: "aa".repeat(28), tokenNameHex: "00", address: ADDR, utxo: `${"bb".repeat(32)}#0` },
      pot: { scriptHash: "cc".repeat(28), policyId: "cc".repeat(28), address: ADDR, referenceScriptUtxo: `${"dd".repeat(32)}#0` },
      fee: { bps: 50, address: ADDR },
    };
    const make = (r: typeof record | (Omit<typeof record, "status"> & { status: "confirmed" })) =>
      new PaydayContract({ provider: {} as never, network: "preprod", networkId: 0, wallet: {} as never, record: r });
    expect(() => make(record)).toThrow(/launching/);
    expect(() => make({ ...record, status: "confirmed" })).not.toThrow();
  });
});

describe("ADA on payout outputs (computed, not a flat 1.5 ADA)", () => {
  const PREPROD_COINS_PER_UTXO_BYTE = 4310;
  const FEE_ADDR = "addr_test1vpm2zlqj44h34w5d30p2zques0y0p2am2tfd53r0pm7mvgcul7ntr";
  const ADA = { policy: "", name: "" };
  const PDUSD = { policy: "ef".repeat(28), name: "7064555344" };
  const coin = (r: ReturnType<typeof payOutput>) => BigInt((r.part as unknown as { output: { amount: { coin: string } } }).output.amount.coin);
  const min = (unit: typeof ADA, amount: bigint) =>
    minCoin(payOutput(FEE_ADDR, unit, amount, PREPROD_COINS_PER_UTXO_BYTE).part, { coinsPerUtxoSize: PREPROD_COINS_PER_UTXO_BYTE });

  it("a small ADA fee goes out at the ledger minimum, and the claiming wallet adds only the difference", () => {
    // 100 ADA claim at 0.5%: a 0.5 ADA fee.
    const r = payOutput(FEE_ADDR, ADA, 500_000n, PREPROD_COINS_PER_UTXO_BYTE);
    expect(coin(r)).toBe(min(ADA, 500_000n));
    expect(coin(r)).toBeLessThan(1_500_000n);
    expect(r.addedAda).toBe(coin(r) - 500_000n);
    expect(r.addedAda).toBeLessThan(1_000_000n); // the flat 1.5 ADA made the payee add 1.0 ADA
  });

  it("an ADA payout at or above the minimum goes out exactly, with nothing added", () => {
    const r = payOutput(FEE_ADDR, ADA, 100_000_000n, PREPROD_COINS_PER_UTXO_BYTE);
    expect(coin(r)).toBe(100_000_000n);
    expect(r.addedAda).toBe(0n);
  });

  it("a token fee output carries exactly its minimum ADA, all of it from the claiming wallet (about 1 to 1.2 ADA)", () => {
    const r = payOutput(FEE_ADDR, PDUSD, 5_000_000n, PREPROD_COINS_PER_UTXO_BYTE);
    expect(coin(r)).toBe(min(PDUSD, 5_000_000n));
    expect(r.addedAda).toBe(coin(r));
    expect(r.addedAda).toBeGreaterThan(900_000n);
    expect(r.addedAda).toBeLessThan(1_300_000n);
  });
});
