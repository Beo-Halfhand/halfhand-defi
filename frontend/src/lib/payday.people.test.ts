// payday.stopPay and payday.removePerson, with the library's answers made up:
// the press reaches the person on the row, wherever they are on the list now,
// or nobody at all.
import { serializeAddressObj, pubKeyAddress, type BrowserWallet } from "@meshsdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const RECORD = __PAYDAY_RECORD__!;
const POT = `${RECORD.pot.policyId}${"5c".repeat(32)}`;
const addr = (b: string) => serializeAddressObj(pubKeyAddress(b.repeat(28)), 0);
const [ME, SAM, MAYA, PRIYA] = [addr("11"), addr("44"), addr("55"), addr("33")];
const POT_AT = { txHash: "a5".repeat(32), outputIndex: 0 };

const lib = { pot: vi.fn(), cancelPayee: vi.fn(), removePayee: vi.fn() };
vi.mock("payday-off-chain", async (real) => ({
  ...(await real<object>()),
  PaydayContract: class {
    pot = lib.pot;
    pots = async () => [];
    cancelPayee = lib.cancelPayee;
    removePayee = lib.removePayee;
  },
}));

vi.stubGlobal("location", { search: "", hash: "" });
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
const { payday } = await import("./payday");

const payee = (address: string, amount = 100n, start = 1_000) => ({ address, amount, period: 7, start, claimed: 0n, end: null });
type Payee = ReturnType<typeof payee>;
const pot = (payees: Payee[], at = POT_AT.txHash) => ({ id: POT, balance: 1_000n, utxo: { input: { ...POT_AT, txHash: at } }, datum: { team: { members: ["11".repeat(28)], threshold: 1 }, unit: { policy: "", name: "" }, payees } });
const wallet = { getChangeAddress: async () => ME, getUsedAddresses: async () => [ME], getUtxos: async () => [] } as unknown as BrowserWallet;
const sign = vi.fn(async () => Promise.reject(Object.assign(new Error("stop here"), { code: "SIGNED" })));
const built = (at = POT_AT.txHash) => ({ txHash: "cd".repeat(32), inputs: [{ ...POT_AT, txHash: at, value: { [POT]: 1n } }], sign });

type Args = Parameters<typeof payday.stopPay>;
/** The page as drawn: `team` at the payroll's first place on chain; the button of row `index`. */
const go = (team: Payee[], index: number, how: "stopPay" | "removePerson" = "stopPay") => {
  const people = team.map((x, i) => ({ index: i, address: x.address, name: x.address === SAM ? "Sam Chen" : null, amount: x.amount, periodMs: x.period, start: x.start })) as Args[1]["people"];
  return payday[how](wallet, { id: POT, approvalsNeeded: 1, at: `${POT_AT.txHash}#0`, people } as Args[1], people[index]);
};
const LATER = "a7".repeat(32);

beforeEach(() => {
  sign.mockClear();
  lib.pot.mockReset();
  lib.cancelPayee.mockReset().mockResolvedValue(built());
  lib.removePayee.mockReset().mockResolvedValue(built());
});

for (const [how, call] of [["stopPay", lib.cancelPayee], ["removePerson", lib.removePayee]] as const)
  describe(`payday.${how}: the person on the row, or nobody`, () => {
    const team = [payee(PRIYA), payee(SAM), payee(MAYA)];
    it("nothing changed: their place, and the wallet is asked", async () => {
      lib.pot.mockResolvedValue(pot(team));
      await expect(go(team, 1, how)).rejects.toMatchObject({ code: "SIGNED" });
      expect(call).toHaveBeenCalledWith(POT, 1);
    });
    it("someone above was removed: their new place", async () => {
      lib.pot.mockResolvedValue(pot(team.slice(1), LATER));
      call.mockResolvedValue(built(LATER));
      await expect(go(team, 1, how)).rejects.toMatchObject({ code: "SIGNED" });
      expect(call).toHaveBeenCalledWith(POT, 0);
    });
    it("they're off the payroll, or back on it with other pay: refused by name", async () => {
      for (const now of [[payee(PRIYA), payee(MAYA)], [payee(PRIYA), payee(MAYA), payee(SAM, 200n)], [payee(PRIYA), payee(SAM, 100n, 2_000), payee(MAYA)]]) {
        lib.pot.mockResolvedValue(pot(now, LATER));
        await expect(go(team, 1, how)).rejects.toThrow("Sam Chen isn't on this payroll any more. Nothing was sent.");
      }
      expect(call).not.toHaveBeenCalled();
    });
    it("it changes between the look and the build: stopped before the wallet is asked", async () => {
      lib.pot.mockResolvedValue(pot(team));
      call.mockResolvedValue(built(LATER));
      await expect(go(team, 1, how)).rejects.toThrow("This payroll changed while you were looking. Nothing was sent.");
      expect(sign).not.toHaveBeenCalled();
    });
    it("on it twice, all alike: by place, and only while the payroll is the one on the page", async () => {
      const twice = [payee(PRIYA), payee(SAM), payee(SAM)];
      lib.pot.mockResolvedValue(pot(twice));
      await expect(go(twice, 2, how)).rejects.toMatchObject({ code: "SIGNED" });
      expect(call).toHaveBeenLastCalledWith(POT, 2);
      call.mockClear();
      lib.pot.mockResolvedValue(pot(twice.slice(1), LATER));
      await expect(go(twice, 1, how)).rejects.toThrow("This payroll changed while you were looking.");
      expect(call).not.toHaveBeenCalled();
    });
    it("twice on the page, and one of the two is gone since: refused on either row, the one left may be the right one", async () => {
      const twice = [payee(PRIYA), payee(SAM), payee(SAM)];
      lib.pot.mockResolvedValue(pot(twice.slice(0, 2), LATER));
      call.mockResolvedValue(built(LATER));
      for (const row of [1, 2]) await expect(go(twice, row, how)).rejects.toThrow("This payroll changed while you were looking.");
      expect(call).not.toHaveBeenCalled();
      // Somebody else who is on it once is still reached.
      await expect(go(twice, 0, how)).rejects.toMatchObject({ code: "SIGNED" });
      expect(call).toHaveBeenCalledWith(POT, 0);
    });
    it("listed twice with different pay isn't a double: each is still told apart", async () => {
      const two = [payee(SAM), payee(SAM, 200n)];
      lib.pot.mockResolvedValue(pot(two.slice(1), LATER));
      call.mockResolvedValue(built(LATER));
      await expect(go(two, 1, how)).rejects.toMatchObject({ code: "SIGNED" });
      expect(call).toHaveBeenCalledWith(POT, 0);
    });
    it("another approver was first: says so; any other refusal stays as it is", async () => {
      lib.pot.mockResolvedValue(pot(team));
      const refused = (why: string) => call.mockResolvedValue({ ...built(), sign: async () => undefined, submit: async () => Promise.reject(Object.assign(new Error("refused"), { code: "REJECTED", cause: why })) });
      refused(`BadInputsUTxO ${POT_AT.txHash}#0`);
      await expect(go(team, 1, how)).rejects.toThrow("Someone else used this payroll at the same moment");
      refused(`BadInputsUTxO ${"0e".repeat(32)}#0`);
      await expect(go(team, 1, how)).rejects.toThrow("money it uses had just moved");
      refused("FeeTooSmallUTxO");
      await expect(go(team, 1, how)).rejects.toMatchObject({ code: "REJECTED" });
    });
  });
