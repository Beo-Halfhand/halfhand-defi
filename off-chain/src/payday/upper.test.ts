import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { PaydayContract, UPPER_MS } from "./contract.js";
import type { Payee, PotDatum } from "./data.js";

// Every payment a person sends closes its time window 10 minutes after it is
// built. With 2 minutes, two Preprod payments expired before any block came
// (bot runs 32 and 37, 12-12: no block for 2 min 38 s and 2 min 17 s, and the
// window had started before the wallet signed).

const ADDR = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";
const FEE_ADDR = "addr_test1vpm2zlqj44h34w5d30p2zques0y0p2am2tfd53r0pm7mvgcul7ntr";
const DOLLAR_UNIT = { policy: "ee".repeat(28), name: "70645553" };
const DOLLAR_KEY = DOLLAR_UNIT.policy + DOLLAR_UNIT.name;
const DAY = 86_400_000;
const TIP = 1_797_016_303_000;
const NOW = TIP + 10_000;
const TEN_MINUTES = 10 * 60_000;
const TEAM = "ab".repeat(28);

type Item = { kind?: string; from?: number; until?: number };

function setup(upperMs?: number) {
  const record = {
    network: "preprod",
    status: "confirmed" as const,
    settings: { policyId: "aa".repeat(28), tokenNameHex: "00", address: ADDR, utxo: `${"bb".repeat(32)}#0` },
    pot: { scriptHash: "cc".repeat(28), policyId: "cc".repeat(28), address: ADDR, referenceScriptUtxo: `${"dd".repeat(32)}#0` },
    fee: { bps: 50, address: FEE_ADDR },
  };
  const provider = { fetchBlockInfo: async () => ({ time: TIP / 1000 }) };
  const c = new PaydayContract({ provider: provider as never, network: "preprod", networkId: 0, wallet: {} as never, record, clock: () => NOW, ...(upperMs ? { upperMs } : {}) });
  const payee: Payee = { address: ADDR, amount: 10_000_000n, start: TIP - 16 * DAY, period: 7 * DAY, claimed: 0n, end: null };
  const datum: PotDatum = { team: { members: [TEAM], threshold: 1 }, unit: DOLLAR_UNIT, payees: [payee] };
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
  const datums: PotDatum[] = [];
  stub.continuation = async (_p: unknown, d: PotDatum) => {
    datums.push(d);
    return { kind: "output" };
  };
  stub.spendPot = () => ({ kind: "spend" });
  stub.paydayRef = () => ({ reference: { txHash: "dd".repeat(32), outputIndex: 0 }, version: "V3" });
  const builder = c.builder as unknown as Record<string, unknown>;
  builder.readPayer = async () => ({
    utxos: [{ txHash: "12".repeat(32), outputIndex: 1, address: ADDR, value: { lovelace: 50_000_000n } }],
    changeAddress: ADDR,
  });
  let items: Item[] = [];
  builder.build = async (i: Item[]) => {
    items = i;
    return { txHash: "00".repeat(32) };
  };
  const until = () => items.find((i) => i.kind === "validity")?.until;
  return { c, until, datums };
}

describe("a payment's time window closes 10 minutes after it is built (bot runs 32 and 37, 12-12)", () => {
  it("the default is 10 minutes", () => {
    expect(UPPER_MS).toBe(TEN_MINUTES);
  });

  it("set up, add a person, add funds, stop pay, take out and collect all close at the clock + 10 minutes", async () => {
    const { c, until } = setup();
    const sends: [string, () => Promise<unknown>][] = [
      ["set up", () => c.createPot({ team: { members: [TEAM], threshold: 1 }, unit: DOLLAR_UNIT, deposit: 0n, signers: [TEAM] })],
      ["add a person", () => c.addPayee("x", { address: ADDR, amount: 5_000_000n, period: 7 * DAY }, [TEAM])],
      ["add funds", () => c.topUp("x", 1_000_000n, TEAM)],
      ["stop pay", () => c.cancelPayee("x", 0, [TEAM])],
      ["take out", () => c.withdraw("x", 1n, ADDR, [TEAM])],
      ["collect", () => c.claim("x", 0)],
    ];
    for (const [what, send] of sends) {
      await send();
      expect({ what, until: until() }).toEqual({ what, until: NOW + TEN_MINUTES });
    }
  });

  it("a person added starts, and a stop takes effect, no earlier than that bound (as the contract requires)", async () => {
    const { c, datums } = setup();
    await c.addPayee("x", { address: ADDR, amount: 5_000_000n, period: 7 * DAY }, [TEAM]);
    expect(datums.at(-1)!.payees.at(-1)!.start).toBe(NOW + TEN_MINUTES);
    await c.cancelPayee("x", 0, [TEAM]);
    expect(datums.at(-1)!.payees[0].end).toBe(NOW + TEN_MINUTES);
  });

  it("upperMs still sets another window", async () => {
    const { c, until } = setup(120_000);
    await c.topUp("x", 1_000_000n, TEAM);
    expect(until()).toBe(NOW + 120_000);
  });
});

describe("the README says what the window means for a stop (review L1, 12-12)", () => {
  const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf-8").replace(/\s+/g, " ");

  it("step 4: a stop takes effect within about the window's minutes, not 'from that moment on'", () => {
    expect(readme).not.toContain("it stops from that moment on");
    expect(readme).toContain(`If the team stops Alice's pay, it stops within about ${UPPER_MS / 60_000} minutes (the payment's time window).`);
  });
});
