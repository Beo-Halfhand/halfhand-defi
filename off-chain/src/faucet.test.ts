import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createFaucet, FAUCET_UNITS, faucetHttp, faucetSettings, redact, utcDay, walletOf } from "./faucet.js";

const addrFor = (keyHash: string, stakeHash?: string) => serializeAddressObj(pubKeyAddress(keyHash, stakeHash), 0);
const ALICE = addrFor("aa".repeat(28));
const ALICE_OTHER_STAKE = addrFor("aa".repeat(28), "bb".repeat(28));
const BOB = addrFor("cc".repeat(28));
const MAINNET = serializeAddressObj(pubKeyAddress("aa".repeat(28)), 1);

const T0 = Date.parse("2026-12-10T20:00:00Z");
const PREPROD = { PAYDAY_FAUCET: "on", CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "preprodFAKEfaucetkey" };

function setup(over: { dailyMax?: number; mint?: (to: string) => Promise<string>; logPath?: string } = {}) {
  let t = T0;
  const minted: string[] = [];
  const logPath = over.logPath ?? join(mkdtempSync(join(tmpdir(), "faucet-")), "preprod.json");
  const faucet = createFaucet({
    dailyMax: over.dailyMax ?? 50,
    logPath,
    now: () => t,
    mint:
      over.mint ??
      (async (to) => {
        minted.push(to);
        return `tx${minted.length}`;
      }),
  });
  return { faucet, minted, logPath, later: (ms: number) => (t += ms) };
}

describe("faucet settings", () => {
  it("is off unless PAYDAY_FAUCET is on", () => {
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET: "" })).toEqual({ ok: false, reason: "off (PAYDAY_FAUCET is not on)" });
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET: "yes" }).ok).toBe(false);
    expect(faucetSettings(PREPROD)).toEqual({ ok: true, dailyMax: 50 });
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET: " ON " }).ok).toBe(true);
  });

  it("runs on preprod only: CARDANO_NETWORK must say preprod, and no devnet INDEXER_URL", () => {
    expect(faucetSettings({ ...PREPROD, CARDANO_NETWORK: "" })).toMatchObject({ ok: false, reason: expect.stringMatching(/preprod only/) });
    expect(faucetSettings({ ...PREPROD, CARDANO_NETWORK: "mainnet" })).toMatchObject({ ok: false, reason: expect.stringMatching(/preprod only/) });
    expect(faucetSettings({ ...PREPROD, INDEXER_URL: "http://localhost:8080/api/v1/" })).toMatchObject({ ok: false, reason: expect.stringMatching(/INDEXER_URL/) });
  });

  it("takes a daily cap, within reason", () => {
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET_DAILY_MAX: "5" })).toEqual({ ok: true, dailyMax: 5 });
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET_DAILY_MAX: "0" }).ok).toBe(false);
    expect(faucetSettings({ ...PREPROD, PAYDAY_FAUCET_DAILY_MAX: "lots" }).ok).toBe(false);
  });

  it("never puts a setting's value in a reason", () => {
    for (const env of [PREPROD, { ...PREPROD, INDEXER_URL: "x" }, { ...PREPROD, CARDANO_NETWORK: "mainnet" }]) {
      expect(JSON.stringify(faucetSettings(env))).not.toContain("FAKEfaucetkey");
    }
  });
});

describe("the faucet", () => {
  it("sends 1,000 test dollars (6 decimals, like USDC)", async () => {
    expect(FAUCET_UNITS).toBe(1_000_000_000n);
    const { faucet, minted } = setup();
    expect(await faucet.request(ALICE)).toEqual({ ok: true, txHash: "tx1", dollars: 1000 });
    expect(minted).toEqual([ALICE]);
  });

  it("once per wallet per UTC day: the same key with another stake part counts as the same wallet", async () => {
    const { faucet, minted, later } = setup();
    await faucet.request(ALICE);
    expect(await faucet.request(ALICE)).toMatchObject({ ok: false, status: 429, message: expect.stringMatching(/already got test dollars today/) });
    expect(await faucet.request(ALICE_OTHER_STAKE)).toMatchObject({ ok: false, status: 429 });
    expect((await faucet.request(BOB)).ok).toBe(true);
    later(4 * 3_600_000 + 1); // 00:00:00.001 UTC, the next day
    expect(utcDay(T0 + 4 * 3_600_000 + 1)).toBe("2026-12-11");
    expect((await faucet.request(ALICE)).ok).toBe(true);
    expect(minted).toEqual([ALICE, BOB, ALICE]);
  });

  it("remembers today's wallets across a restart", async () => {
    const first = setup();
    await first.faucet.request(ALICE);
    const again = setup({ logPath: first.logPath });
    expect(await again.faucet.request(ALICE)).toMatchObject({ ok: false, status: 429 });
    expect(again.minted).toEqual([]);
    expect(JSON.parse(readFileSync(first.logPath, "utf-8")).wallets).toEqual({ ["aa".repeat(28)]: "tx1" });
  });

  it("stops at the daily cap", async () => {
    const { faucet } = setup({ dailyMax: 1 });
    await faucet.request(ALICE);
    expect(await faucet.request(BOB)).toMatchObject({ ok: false, status: 429, message: expect.stringMatching(/all of today's test dollars/) });
  });

  it("refuses anything but a preprod wallet address, without minting", async () => {
    const { faucet, minted } = setup();
    for (const bad of [MAINNET, "addr_test1nope", "", "<script>"]) {
      expect(await faucet.request(bad)).toMatchObject({ ok: false, status: 400 });
    }
    expect(minted).toEqual([]);
    expect(walletOf(ALICE_OTHER_STAKE)).toBe("aa".repeat(28));
  });

  it("a failed mint doesn't use up the wallet's turn, and says nothing about why", async () => {
    let fail = true;
    const { faucet } = setup({
      mint: async () => {
        if (fail) throw new Error("boom https://preprodFAKEfaucetkey.example");
        return "txOK";
      },
    });
    const r = await faucet.request(ALICE);
    expect(r).toEqual({ ok: false, status: 502, message: "The faucet couldn't send test dollars just now. Try again in a minute." });
    fail = false;
    expect(await faucet.request(ALICE)).toEqual({ ok: true, txHash: "txOK", dollars: 1000 });
  });

  it("runs one request at a time: two clicks at once mint once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let mints = 0;
    const { faucet } = setup({
      mint: async () => {
        mints++;
        await gate;
        return "tx";
      },
    });
    const a = faucet.request(ALICE);
    const b = faucet.request(ALICE);
    release();
    const results = await Promise.all([a, b]);
    expect(mints).toBe(1);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
  });

  it("redacts provider keys from logged errors", () => {
    expect(redact("GET https://preprodFAKEfaucetkey.demeter.run failed", { DEMETER_API_KEY: "preprodFAKEfaucetkey" })).toBe("GET https://<DEMETER_API_KEY>.demeter.run failed");
  });
});

describe("the faucet over HTTP", () => {
  it("GET says whether it is on; POST asks; off means 404 and no mint", async () => {
    const { faucet } = setup();
    expect(await faucetHttp("GET", "", null)).toEqual({ status: 200, json: { enabled: false } });
    expect(await faucetHttp("GET", "", faucet)).toEqual({ status: 200, json: { enabled: true, dollars: 1000 } });
    expect((await faucetHttp("POST", JSON.stringify({ address: ALICE }), null)).status).toBe(404);
    expect(await faucetHttp("POST", JSON.stringify({ address: ALICE }), faucet)).toEqual({ status: 200, json: { txHash: "tx1", dollars: 1000 } });
    expect((await faucetHttp("POST", "not json", faucet)).status).toBe(400);
    expect((await faucetHttp("DELETE", "", faucet)).status).toBe(405);
  });
});
