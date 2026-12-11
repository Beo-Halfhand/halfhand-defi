import { describe, expect, it } from "vitest";

import { PaydayContract } from "./contract.js";
import type { Payee, PotDatum } from "./data.js";

// A claim's or a removal's time window starts at the network's newest block or
// at the clock less 20 s, whichever is earlier. The ledger checks a window
// against its newest block, not the clock: a block 38 s old refused a claim
// whose window opened at the clock less 20 s (preprod bot run 2, 12-11:
// OutsideValidityIntervalUTxO with the ledger's slot before invalidBefore).

const ADDR = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const FEE_ADDR = "addr_test1vpm2zlqj44h34w5d30p2zques0y0p2am2tfd53r0pm7mvgcul7ntr";
const DOLLAR_UNIT = { policy: "ee".repeat(28), name: "70645553" };
const DOLLAR_KEY = DOLLAR_UNIT.policy + DOLLAR_UNIT.name;
const DAY = 86_400_000;
const TIP = 1_797_016_303_000; // the newest block's time (whole seconds, as providers give it)
const NOW = TIP + 60_000; // the clock, a minute past the newest block
const UPPER_MS = 120_000;

type Item = { kind?: string; from?: number; until?: number };

function setup(o: { tip?: () => Promise<unknown>; payee: Partial<Payee> }) {
  const record = {
    network: "preprod",
    status: "confirmed" as const,
    settings: { policyId: "aa".repeat(28), tokenNameHex: "00", address: ADDR, utxo: `${"bb".repeat(32)}#0` },
    pot: { scriptHash: "cc".repeat(28), policyId: "cc".repeat(28), address: ADDR, referenceScriptUtxo: `${"dd".repeat(32)}#0` },
    fee: { bps: 50, address: FEE_ADDR },
  };
  const tipReads: string[] = [];
  const provider = {
    fetchBlockInfo: async (h: string) => {
      tipReads.push(h);
      return o.tip ? o.tip() : { time: TIP / 1000, slot: "141333103" };
    },
  };
  const c = new PaydayContract({ provider: provider as never, network: "preprod", networkId: 0, wallet: {} as never, record, clock: () => NOW });
  const payee: Payee = { address: ADDR, amount: 10_000_000n, start: TIP - 16 * DAY, period: 7 * DAY, claimed: 0n, end: null, ...o.payee };
  const datum: PotDatum = { team: { members: ["ab".repeat(28)], threshold: 1 }, unit: DOLLAR_UNIT, payees: [payee] };
  const pot = {
    id: "cc".repeat(28) + "01",
    utxo: { input: { txHash: "ef".repeat(32), outputIndex: 0 }, output: { address: ADDR, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: DOLLAR_KEY, quantity: "100000000" }] } },
    datum,
    balance: 100_000_000n,
  };
  const stub = c as unknown as Record<string, unknown>;
  stub.pot = async () => pot;
  stub.feeSettings = async () => ({ utxo: { input: { txHash: "bb".repeat(32), outputIndex: 0 }, output: { address: ADDR, amount: [] } }, fee: { feeBps: 50, feeAddress: FEE_ADDR } });
  stub.utxoCostPerByte = async () => 4310;
  stub.continuation = async () => ({ kind: "output" });
  stub.spendPot = () => ({ kind: "spend" });
  let items: Item[] = [];
  (c.builder as unknown as { build: (i: Item[]) => Promise<unknown> }).build = async (i) => {
    items = i;
    return { txHash: "00".repeat(32) };
  };
  const window = () => items.find((i) => i.kind === "validity");
  return { c, window, tipReads };
}

describe("a claim's window opens no later than the network's newest block (run 2, 12-11)", () => {
  it("claim: opens at the newest block when the clock less 20 s is past it; closes 2 minutes after the clock", async () => {
    const { c, window, tipReads } = setup({ payee: {} });
    await c.claim("x", 0);
    expect(tipReads).toEqual(["latest"]);
    expect(window()).toEqual({ kind: "validity", from: TIP, until: NOW + UPPER_MS });
  });

  it("claim: opens at the clock less 20 s when the newest block is younger than that", async () => {
    const { c, window } = setup({ tip: async () => ({ time: (NOW - 5_000) / 1000 }), payee: {} });
    await c.claim("x", 0);
    expect(window()).toEqual({ kind: "validity", from: NOW - 20_000, until: NOW + UPPER_MS });
  });

  it("claim: falls back to the clock less 20 s when the newest block can't be read", async () => {
    for (const tip of [async () => Promise.reject(new Error("429")), async () => ({}), async () => ({ time: "soon" })]) {
      const { c, window } = setup({ tip, payee: {} });
      await c.claim("x", 0);
      expect(window()).toEqual({ kind: "validity", from: NOW - 20_000, until: NOW + UPPER_MS });
    }
  });

  it("claim and quote never count a payday the network's newest block hasn't reached", async () => {
    // Paydays at TIP + 30 s (and every 7 days before it): the clock less 20 s is past it, the newest block isn't.
    const start = TIP + 30_000 - 7 * DAY;
    const { c } = setup({ payee: { start } });
    await expect(c.claim("x", 0)).rejects.toThrow(/Nothing to claim yet/);
    const q = await c.quote("x", 0);
    expect(q.owed).toBe(0n);
  });

  it("quote counts the same pay as the claim it previews", async () => {
    const { c } = setup({ payee: {} });
    const q = await c.quote("x", 0);
    const { amount } = await c.claim("x", 0);
    expect(q.owed).toBe(20_000_000n); // two whole weeks by the newest block
    expect(q.amount).toBe(amount);
  });

  it("removePayee: opens at the newest block; a stop the newest block hasn't reached is not yet a stop", async () => {
    const done = setup({ payee: { end: TIP - 1_000, start: TIP - 1_000 - 14 * DAY, claimed: 20_000_000n } });
    await done.c.removePayee("x", 0, ["ab".repeat(28)]);
    expect(done.window()).toEqual({ kind: "validity", from: TIP });

    const soon = setup({ payee: { end: TIP + 30_000, start: TIP + 30_000 - 14 * DAY, claimed: 20_000_000n } });
    await expect(soon.c.removePayee("x", 0, ["ab".repeat(28)])).rejects.toThrow(/hasn't stopped yet/);
  });
});
