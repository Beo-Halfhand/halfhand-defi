import { describe, expect, it } from "vitest";

import { rememberAccount, sameAccount, sumBalance, walletBalance, walletChoices } from "./wallet";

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
