// USDM (Moneta's dollar; tUSDM on Preprod) as a second dollar a payroll may pay in.
// Its decimals are whatever its issuer put on chain (6 for tUSDM, read 12-11
// from the CIP-68 reference datum). Every amount the app shows, takes, holds
// back or exports must follow the token's own decimals: the money-path tests
// below run at 2, 6, 8 and 18 decimals, so a hard-coded 6 anywhere fails them.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { claimable, MAX_FEE_BPS, protocolFee, UPPER_MS, type Payee } from "payday-off-chain";
import { beforeEach, describe, expect, it } from "vitest";

import { importRows } from "./csvImport";
import { approverAddress } from "./payrolls";
import { plainError } from "./errors";
import { needAt, todos, type PlanPerson } from "./plan";
import { toCsv, type Activity } from "./records";
import { assertDecimals, checkDecimals, forgetDecimalReads } from "./tokenCheck";
import { money, moneyUp, parseMoney, plainUnitsUp, TOKENS, tokenById, tokenByUnit, usdmToken, type Token } from "./tokens";
import { sumBalance } from "./wallet";

const file = JSON.parse(readFileSync(resolve(__dirname, "../../../deployments/preprod.usdm.json"), "utf8"));
const usdmAt = (decimals: number): Token => usdmToken({ unit: file.unit, decimals, ticker: "tUSDM" })!;

describe("the build's USDM is the token on chain", () => {
  it("unit = policy + CIP-67 label 333 + \"tUSDM\"", () => {
    expect(file.unit).toBe(file.policyId + file.assetNameHex);
    expect(file.policyId).toBe("e675b46e4d2242c991a8932a99db3044e80515ae14b4c4ccf6b3f4c9");
    expect(file.assetNameHex).toBe("0014df10" + Buffer.from("tUSDM").toString("hex"));
    // Its reference token: same policy, label 100.
    expect(file.decimalsReadFrom.referenceUnit).toBe(file.policyId + "000643b0" + Buffer.from("tUSDM").toString("hex"));
  });

  it("decimals in the file match the reference datum read from Preprod (12-11)", () => {
    // Inline datum of d137f39e…c0c2#2, as the provider returned it: constr 0 [metadata map, version 1, extra].
    const datum = readFileSync(resolve(__dirname, "fixtures/tusdm-reference-datum.hex"), "utf8").trim();
    const key = Buffer.from("decimals").toString("hex"); // CBOR bytes(8) "decimals" = 48 6465…
    const at = datum.indexOf("48" + key);
    expect(at).toBeGreaterThan(0);
    const value = parseInt(datum.slice(at + 2 + key.length, at + 4 + key.length), 16); // a small CBOR uint is one byte
    expect(value).toBe(file.decimals);
    expect(value).toBe(6);
  });

  it("the app's USDM choice uses the file's unit, decimals and ticker", () => {
    const t = tokenById("usdm");
    expect(t).toBeTruthy();
    expect(t.unit).toBe(file.unit);
    expect(t.decimals).toBe(file.decimals);
    expect(t.ticker).toBe("tUSDM");
    expect(t.dollars).toBe(true);
    expect(tokenByUnit(file.unit)).toBe(t);
    expect(t.label).toMatch(/USDM/);
    expect(t.blurb).toMatch(/USDM on Preprod/);
  });

  it("tUSDM is first (what Set up starts at: a visitor can get it), then pdUSD, tADA last", () => {
    expect(TOKENS.map((t) => t.id)).toEqual(["usdm", "usdcx", "ada"]);
    expect(tokenById("usdcx").ticker).toBe("pdUSD");
  });

  it("decimals come from the settings, never a fixed 6", () => {
    for (const d of [0, 2, 8, 18]) expect(usdmAt(d).decimals).toBe(d);
    expect(usdmToken(null)).toBeNull();
    expect(usdmToken({ unit: "", decimals: 6, ticker: "x" })).toBeNull();
  });
});

describe("amounts follow the token's decimals (2, 6, 8, 18)", () => {
  for (const d of [2, 6, 8, 18]) {
    const t = usdmAt(d);
    const u = (cents: bigint) => (cents * 10n ** BigInt(d)) / 100n;
    it(`${d} decimals: typed, shown, picked and exported the same`, () => {
      expect(parseMoney("1,234.56", t)).toBe(u(123_456n));
      expect(parseMoney("$62.5", t)).toBe(u(6_250n));
      expect(parseMoney("62.505", t)).toBeNull(); // dollars take cents
      expect(money(u(123_456n), t)).toBe("$1,234.56");
      expect(plainUnitsUp(u(123_456n), t)).toBe("1234.56");
      const csv = toCsv([activity(t, u(8_494n), (u(8_494n) * 50n) / 10_000n)]).trim().split("\r\n")[1];
      expect(csv).toContain(",84.94,");
      // The 0.5% fee of $84.94 is $0.4247: exact where the token has the digits, never cut to cents.
      expect(csv).toContain(d >= 4 ? ",0.4247,tUSDM," : ",0.42,tUSDM,");
    });
    if (d > 2)
      it(`${d} decimals: a part-cent rounds up where someone must add it`, () => {
        const third = u(1n) / 3n; // a third of a cent
        expect(money(u(1_000n) + third, t)).toBe("$10.00");
        expect(moneyUp(u(1_000n) + third, t)).toBe("$10.01");
        expect(plainUnitsUp(u(1_000n) + third, t)).toBe("10.01");
      });
  }

  // The contract's own maths: fee = amount × bps ÷ 10,000 rounded down, and the
  // people ahead of you held back at the 5% cap. In raw units, any decimals.
  for (const d of [6, 8, 18]) {
    it(`${d} decimals: what the app asks to add lets everyone collect, the fee and the 5% hold included`, () => {
      const t = usdmAt(d);
      const u = (cents: bigint) => (cents * 10n ** BigInt(d)) / 100n;
      const T = 1_800_000_000_000;
      const W = 7 * 86_400_000;
      const chain: Payee[] = [
        { address: "a", amount: u(37n), period: W, start: T - W - 1, claimed: 0n, end: null },
        { address: "b", amount: u(1_000n), period: W, start: T - W - 1, claimed: 0n, end: null },
      ];
      const plan: PlanPerson[] = chain.map((p) => ({ address: p.address, amount: p.amount, periodMs: p.period, start: p.start, owed: p.amount }));
      // b collects $10.00 + 0.5% fee; a's $0.37 ahead is held at 5%.
      const need = needAt(plan, 50, T, T);
      expect(need).toBe(u(1_000n) + protocolFee(u(1_000n), 50) + u(37n) + protocolFee(u(37n), MAX_FEE_BPS));
      const todo = todos(plan, 0n, 50, T, (a) => moneyUp(a, t))[0].text;
      expect(todo).toBe("Add funds: $10.44 more so everyone can collect what's ready");
      const added = parseMoney(todo.match(/\$([0-9.,]+)/)![1], t)!;
      for (const i of [0, 1]) expect(claimable(chain, i, added, 50, T, T + UPPER_MS).short).toBe(false);
      // One cent less than the pick, and b is short.
      expect(claimable(chain, 1, added - u(1n), 50, T, T + UPPER_MS).short).toBe(true);
    });
  }
});

describe("USDM in the rest of the app", () => {
  const USDM = tokenById("usdm");
  const PDUSD = tokenById("usdcx");
  const now = Date.UTC(2026, 11, 11, 20);
  const addr = approverAddress("0".repeat(55) + "7"); // a made-up key's test-network address
  const amountOf = (r: ReturnType<typeof importRows>) => (r.ok ? r.rows[0]?.amount : `refused: ${r.errors[0]}`);
  const firstError = (r: ReturnType<typeof importRows>) => (r.ok ? "imported" : r.errors[0]);
  const csv = (amount: string) => `name,wallet address,amount,how often,start date\nKim Park,${addr},${amount},weekly,2026-12-01\n`;

  it("a spreadsheet may name the payroll's own money, not another's", () => {
    expect(amountOf(importRows(csv("1200 USDM"), USDM, [], now))).toBe("1200");
    expect(amountOf(importRows(csv("1200 tUSDM"), USDM, [], now))).toBe("1200");
    expect(firstError(importRows(csv("1200 pdUSD"), USDM, [], now))).toMatch(/"1200 pdUSD" is in pdUSD, but this payroll pays in tUSDM/);
    expect(firstError(importRows(csv("1200 USDM"), PDUSD, [], now))).toMatch(/"1200 USDM" is in tUSDM, but this payroll pays in pdUSD/);
    expect(amountOf(importRows(csv("1200 pdUSD"), PDUSD, [], now))).toBe("1200");
  });

  it("the wallet balance counts pdUSD and USDM apart", () => {
    const utxo = (amount: [string, string][]) => ({ output: { amount: amount.map(([unit, quantity]) => ({ unit, quantity })) } });
    expect(sumBalance([utxo([["lovelace", "5000000"], [PDUSD.unit, "700000000"], [USDM.unit, "1000000000"]])], PDUSD.unit, USDM.unit)).toEqual({
      lovelace: 5_000_000n,
      dollars: 700_000_000n,
      usdm: 1_000_000_000n,
    });
  });

  it("not enough USDM in the wallet is said in USDM", () => {
    const err = Object.assign(new Error("x of y are missing"), { code: "INSUFFICIENT_FUNDS", details: { unit: USDM.unit, missing: 5_000_000n, available: 10_000_000n } });
    expect(plainError(err)).toBe("Your wallet doesn't have enough tUSDM for this. It has $10.00; $5.00 more is needed. Nothing was sent.");
  });

  it("CSV names the money: pdUSD and tUSDM payrolls can't be mixed up", () => {
    const rows = toCsv([activity(USDM, 1_000_000n, 5_000n), activity(PDUSD, 1_000_000n, 5_000n)]).trim().split("\r\n");
    expect(rows[1]).toContain(",1.00,0.005,tUSDM,");
    expect(rows[2]).toContain(",1.00,0.005,pdUSD,");
  });
});

describe("decimals are read again from the chain before USDM moves", () => {
  const T = tokenById("usdm");
  const chainSays = (decimals: unknown) => async () => ({ onchain_metadata: { decimals } });
  beforeEach(() => forgetDecimalReads());

  it("same as the app's: fine", async () => {
    expect(await checkDecimals(T, chainSays(6))).toEqual({ ok: true, read: 6 });
    expect(await checkDecimals(T, chainSays("6"))).toEqual({ ok: true, read: 6 });
    await expect(assertDecimals(T, chainSays(6))).resolves.toBeUndefined();
  });

  it("the issuer changed them: refused, plainly, before anything is built", async () => {
    expect(await checkDecimals(T, chainSays(8))).toEqual({ ok: false, read: 8, expected: 6 });
    await expect(assertDecimals(T, chainSays(8))).rejects.toThrow(/tUSDM's issuer now lists it with 8 decimal places on chain; this app counts 6\. .*nothing was sent/);
  });

  it("a refusal is read again next time; a pass is read once per page", async () => {
    let reads = 0;
    let says = 8;
    const get = async () => (reads++, { onchain_metadata: { decimals: says } });
    await expect(assertDecimals(T, get)).rejects.toThrow();
    says = 6;
    await assertDecimals(T, get);
    await assertDecimals(T, get);
    expect(reads).toBe(2);
  });

  it("the chain doesn't say (read failed, no metadata): the build's value, itself read from the chain, stands", async () => {
    expect(await checkDecimals(T, async () => Promise.reject(new Error("429")))).toEqual({ ok: true, read: null });
    expect(await checkDecimals(T, async () => null)).toEqual({ ok: true, read: null });
    expect(await checkDecimals(T, async () => ({ onchain_metadata: null }))).toEqual({ ok: true, read: null });
  });

  it("ADA and pdUSD (decimals fixed by us) aren't read", async () => {
    let reads = 0;
    await assertDecimals(tokenById("ada"), async () => (reads++, null));
    await assertDecimals(tokenById("usdcx"), async () => (reads++, { onchain_metadata: { decimals: 8 } }));
    expect(reads).toBe(0);
  });
});

function activity(token: Token, amount: bigint, fee: bigint): Activity {
  return { kind: "collected", label: "Collected pay", time: Date.UTC(2026, 11, 11, 20), member: "addr_test1kim", memberName: "Kim Park", amount, fee, token, payrollName: "Lakeside Café", txHash: "" };
}
