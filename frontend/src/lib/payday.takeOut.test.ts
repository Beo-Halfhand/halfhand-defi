// payday.takeOut, with the library's answers made up: the app's own checks must
// stop a bad one before the wallet is asked (outside review 12-25).
import { serializeAddressObj, pubKeyAddress, type BrowserWallet } from "@meshsdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const RECORD = __PAYDAY_RECORD__!;
const POT = `${RECORD.pot.policyId}${"5c".repeat(32)}`;
const addr = (b: string) => serializeAddressObj(pubKeyAddress(b.repeat(28)), 0);
const [ME, THIEF] = [addr("11"), addr("22")];
const POT_AT = { txHash: "a5".repeat(32), outputIndex: 0 };

const lib = { pot: vi.fn(), withdraw: vi.fn() };
vi.mock("payday-off-chain", async (real) => ({
  ...(await real<object>()),
  PaydayContract: class {
    pot = lib.pot;
    pots = async () => [];
    withdraw = lib.withdraw;
  },
}));

vi.stubGlobal("location", { search: "", hash: "" });
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
const { payday } = await import("./payday");
const { TOKENS } = await import("./tokens");

const token = { ...TOKENS.find((t) => t.id === "ada")! };
const pot = (over: { members?: string[]; threshold?: number; balance?: bigint; at?: string } = {}) => ({
  id: POT,
  balance: over.balance ?? 100_000_000n,
  utxo: { input: { ...POT_AT, txHash: over.at ?? POT_AT.txHash } },
  datum: { team: { members: over.members ?? ["11".repeat(28)], threshold: over.threshold ?? 1 }, unit: { policy: "", name: "" }, payees: [] },
});
const wallet = { getChangeAddress: async () => ME, getUsedAddresses: async () => [ME], getUtxos: async () => [] } as unknown as BrowserWallet;
const sign = vi.fn(async () => Promise.reject(Object.assign(new Error("stop here"), { code: "SIGNED" })));
const back = { address: RECORD.pot.address, value: { lovelace: 1n, [POT]: 1n } };
const built = (...outputs: unknown[]) => ({ txHash: "cd".repeat(32), validity: { until: 1 }, inputs: [{ ...POT_AT, value: { [POT]: 1n } }], outputs, sign, submit: vi.fn(), awaitInclusion: vi.fn() });
const payroll = { id: POT, token, mine: true, at: `${POT_AT.txHash}#0` } as Parameters<typeof payday.takeOut>[1];
const go = (amount = 10_000_000n) => payday.takeOut(wallet, payroll, amount);

beforeEach(() => {
  sign.mockClear();
  lib.pot.mockReset().mockResolvedValue(pot());
  lib.withdraw.mockReset().mockResolvedValue(built(back, { address: ME, value: { lovelace: 10n } }));
});

describe("payday.takeOut: stopped before the wallet is asked", () => {
  it("a good one reaches the wallet, asked for with the signer's own address", async () => {
    await expect(go()).rejects.toMatchObject({ code: "SIGNED" });
    expect(sign).toHaveBeenCalledOnce();
    expect(lib.withdraw).toHaveBeenCalledWith(POT, 10_000_000n, ME);
  });
  it("an output to anyone else", async () => {
    lib.withdraw.mockResolvedValue(built(back, { address: ME, value: { lovelace: 1n } }, { address: THIEF, value: { lovelace: 9n } }));
    await expect(go()).rejects.toThrow("would have gone somewhere other than your wallet");
    expect(sign).not.toHaveBeenCalled();
  });
  it("not an approver any more", async () => {
    lib.pot.mockResolvedValue(pot({ members: ["22".repeat(28)] }));
    await expect(go()).rejects.toThrow("Only this payroll's approvers can take money out");
    expect(lib.withdraw).not.toHaveBeenCalled();
  });
  it("two signatures needed by now", async () => {
    lib.pot.mockResolvedValue(pot({ members: ["11".repeat(28), "22".repeat(28)], threshold: 2 }));
    await expect(go()).rejects.toThrow("needs 2 approvers to sign");
  });
  it("too much for what the payroll holds now", async () => {
    await expect(go(80_000_001n)).rejects.toThrow("You can take out up to 80 tADA right now.");
    await expect(go(80_000_000n)).rejects.toMatchObject({ code: "SIGNED" });
  });
  it("too much by the time it is built: the library's raw number is never shown", async () => {
    lib.pot.mockResolvedValueOnce(pot()).mockResolvedValue(pot({ balance: 25_000_000n, at: "a6".repeat(32) }));
    lib.withdraw.mockRejectedValue(new Error("You can take out up to 5000000 right now; the rest is owed to people."));
    await expect(go()).rejects.toThrow("That's too much. You can take out up to 5 tADA right now.");
    expect(sign).not.toHaveBeenCalled();
  });
  it("the payroll isn't the one the page showed, and the amount still fits: refused with what it holds now", async () => {
    lib.pot.mockResolvedValue(pot({ balance: 70_000_000n, at: "a6".repeat(32) }));
    await expect(go()).rejects.toThrow("This payroll changed since the page last read it. It holds 70 tADA now. Nothing was sent. Check the new numbers, then press again.");
    expect(lib.withdraw).not.toHaveBeenCalled();
  });
  it("the same balance, but another approver was added: that is a change too", async () => {
    lib.pot.mockResolvedValue(pot({ members: ["11".repeat(28), "22".repeat(28)], at: "a6".repeat(32) }));
    await expect(go()).rejects.toThrow("This payroll changed since the page last read it.");
    expect(lib.withdraw).not.toHaveBeenCalled();
  });
  it("it changes between the check and the build: the finished payment spends another state than the page showed", async () => {
    lib.pot.mockResolvedValueOnce(pot()).mockResolvedValue(pot({ balance: 70_000_000n, at: "a6".repeat(32) }));
    lib.withdraw.mockResolvedValue({ ...built(back, { address: ME, value: { lovelace: 10n } }), inputs: [{ txHash: "a6".repeat(32), outputIndex: 0, value: { [POT]: 1n } }] });
    await expect(go()).rejects.toThrow("It holds 70 tADA now. Nothing was sent.");
    expect(sign).not.toHaveBeenCalled();
  });
});
