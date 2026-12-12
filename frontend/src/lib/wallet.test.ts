import { describe, expect, it } from "vitest";

import { checkPreprod, rememberAccount, sameAccount, sumBalance, walletBalance, walletChoices } from "./wallet";

const PDUSD = "1862f4e4" + "00".repeat(24) + "7064555344";
const u = (amount: [string, string][]) => ({ output: { amount: amount.map(([unit, quantity]) => ({ unit, quantity })) } });

describe("wallet balance: what the chain holds, not the wallet's own count", () => {
  it("sums ADA and the payroll dollar, ignoring other tokens", () => {
    expect(sumBalance([u([["lovelace", "5000000"]]), u([["lovelace", "9973496742"], [PDUSD, "700000000"], ["ab".repeat(30), "1"]])], PDUSD)).toEqual({
      lovelace: 9_978_496_742n,
      dollars: 700_000_000n,
      usdm: 0n,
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

describe("sameAccount (switching accounts in the wallet without reconnecting)", () => {
  const wallet = (addr: { v: string }) => ({ getChangeAddress: async () => addr.v });
  it("lets the money action go on when the wallet still signs as the account shown", async () => {
    const a = { v: "addr_test1qqaaaa" };
    const w = wallet(a);
    rememberAccount(w, a.v);
    await expect(sameAccount(w)).resolves.toBeUndefined();
  });
  it("stops it, before anything is built, when the wallet now signs as another account", async () => {
    const a = { v: "addr_test1qqaaaa" };
    const w = wallet(a);
    rememberAccount(w, a.v);
    a.v = "addr_test1qqbbbbbbbbbbbbbbbbzzzz";
    await expect(sameAccount(w)).rejects.toMatchObject({ code: "ACCOUNT_SWITCHED", message: expect.stringContaining("switched accounts") });
  });
  it("says nothing for a wallet it never saw connect", async () => {
    await expect(sameAccount(wallet({ v: "x" }))).resolves.toBeUndefined();
  });
});

// Hand test 12-11: the sign-in card showed lace · eternl · 1AM · 1AM.
describe("sign-in: one button per wallet", () => {
  const w = (id: string, name: string, icon: string) => ({ id, name, icon });
  it("a wallet under two keys (same name and icon) shows once", () => {
    const found = [w("oneam", "1AM", "i-1am"), w("eternl", "eternl", "i-et"), w("1am", "1AM", "i-1am"), w("lace", "lace", "i-lace")];
    expect(walletChoices(found).map((x) => x.name)).toEqual(["lace", "eternl", "1AM"]);
  });
  it("same name, other icon: two different wallets, both kept", () => {
    expect(walletChoices([w("a", "Wallet", "i-1"), w("b", "Wallet", "i-2")])).toHaveLength(2);
  });
  it("names match whatever their case or spacing", () => {
    expect(walletChoices([w("a", "1AM", "i"), w("b", " 1am ", "i")])).toEqual([w("a", "1AM", "i")]);
  });
});

describe("sign-in: the network check reads more than one coin, and gives the provider time (Preprod bot run 25, 12-12)", () => {
  const coin = (h: string) => ({ input: { txHash: h.repeat(64), outputIndex: 0 }, output: { address: "", amount: [] } });
  const preprod = (coins: string[]) => ({ getNetworkId: async () => 0, getUtxos: async () => coins.map(coin) }) as never;
  const DIFFERENT = { ok: false, reason: "Your wallet is on a different test network. Switch it to Preprod, then connect again." };

  it("the newest coin's tx isn't readable yet, an older one is: Preprod", async () => {
    const asked: string[] = [];
    const get = async (path: string) => (asked.push(path), path.includes("a".repeat(64)) ? null : { hash: "x" });
    await expect(checkPreprod(preprod(["a", "b"]), { get, waits: [], sleep: async () => {} })).resolves.toEqual({ ok: true });
    expect(asked).toEqual([`txs/${"a".repeat(64)}`, `txs/${"b".repeat(64)}`]);
  });

  it("one new coin the provider hasn't caught up with: looks again after a wait, then Preprod", async () => {
    let calls = 0;
    const slept: number[] = [];
    const get = async () => (++calls < 3 ? null : { hash: "x" });
    await expect(checkPreprod(preprod(["c"]), { get, waits: [5_000, 10_000, 15_000], sleep: async (ms) => void slept.push(ms) })).resolves.toEqual({ ok: true });
    expect(slept).toEqual([5_000, 10_000]);
  });

  it("none of its transactions is on Preprod, after every wait: a different network", async () => {
    const slept: number[] = [];
    await expect(checkPreprod(preprod(["d", "e"]), { get: async () => null, waits: [5_000, 10_000], sleep: async (ms) => void slept.push(ms) })).resolves.toEqual(DIFFERENT);
    expect(slept).toEqual([5_000, 10_000]);
  });

  it("an empty wallet and Mainnet, as before", async () => {
    await expect(checkPreprod(preprod([]), { get: async () => null })).resolves.toEqual({ ok: true });
    const main = { getNetworkId: async () => 1, getUtxos: async () => [] } as never;
    await expect(checkPreprod(main)).resolves.toMatchObject({ ok: false, reason: expect.stringContaining("Mainnet") });
  });
});
