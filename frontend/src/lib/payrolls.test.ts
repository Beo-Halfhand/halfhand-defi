import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { Payee } from "payday-off-chain";
import { describe, expect, it } from "vitest";

import { aheadOfYou, walletKey, actionToken, approverAddress, approverShown, defaultPayrollId, distinctNames, fundBlocked, keyOf, NOT_MINE_LABEL, orderPayrolls, pickerLabels } from "./payrolls";

const ME = "ab".repeat(28);
const STRANGER = "cd".repeat(28);

// Found on chain in this order: the stranger's pot is older, so it comes first.
const strangersPot = { id: "pot-stranger", members: [STRANGER, ME] };
const myFirst = { id: "pot-mine-1", members: [ME] };
const myNewest = { id: "pot-mine-2", members: [ME] };

describe("which payroll the Payroll screen shows", () => {
  it("shows a payroll this browser created, never an older one a stranger listed you on", () => {
    const list = orderPayrolls([strangersPot, myFirst, myNewest], ["pot-mine-1", "pot-mine-2"]);
    expect(list.map((p) => [p.id, p.mine])).toEqual([
      ["pot-mine-2", true],
      ["pot-mine-1", true],
      ["pot-stranger", false],
    ]);
    expect(defaultPayrollId(list)).toBe("pot-mine-2");
  });

  it("opens nothing by default when the only payroll is someone else's (set-up stays on screen)", () => {
    const list = orderPayrolls([strangersPot], []);
    expect(list).toEqual([{ ...strangersPot, mine: false }]);
    expect(defaultPayrollId(list)).toBeNull();
  });

  it("ignores names remembered for pots that aren't on chain any more", () => {
    expect(orderPayrolls([myFirst], ["gone", "pot-mine-1"]).map((p) => p.id)).toEqual(["pot-mine-1"]);
  });

  it("labels the others plainly", () => {
    expect(NOT_MINE_LABEL).toBe("Someone added you as an approver");
  });
});

describe("approver addresses", () => {
  it("shows each approver as a preprod address of their key, with no stake part", () => {
    for (const k of [ME, STRANGER]) {
      const a = approverAddress(k);
      expect(a.startsWith("addr_test1v")).toBe(true);
      const d = deserializeAddress(a);
      expect(d.pubKeyHash).toBe(k);
      expect(d.stakeCredentialHash).toBe("");
      expect(keyOf(a)).toBe(k);
    }
  });
});

describe("funding", () => {
  it("funds your own payroll without a second look", () => {
    expect(fundBlocked({ mine: true }, false)).toBeNull();
  });

  it("refuses to fund a payroll you didn't create until you confirm", () => {
    expect(fundBlocked({ mine: false }, false)).toMatch(/didn't create this payroll/);
    expect(fundBlocked({ mine: false }, true)).toBeNull();
  });

  it("asks you to set up a payroll when none is open", () => {
    expect(fundBlocked(null, true)).toMatch(/Set up your payroll first/);
  });
});

describe("approverShown: the address that was entered, not one rebuilt from the key", () => {
  // Made-up keys. An approver entered a base address (addr_test1q…); the payroll card showed the plain one (addr_test1v…).
  const ENTERED = "addr_test1qpdp0sx7tgtuphj6zlqdukshcr09597qmedp0sx7tgtuphh85xcv9eapkrpw0gdsctn6rvxzu7smpsh85xcv9eapkrpq30d9ff";
  const KEY = "5a17c0de5a17c0de5a17c0de5a17c0de5a17c0de5a17c0de5a17c0de";

  it("the stored key is the entered address's signing key (stored right)", () => {
    expect(keyOf(ENTERED)).toBe(KEY);
  });

  it("shows the entered address when this browser knows it", () => {
    expect(approverShown(KEY, [ENTERED])).toBe(ENTERED);
  });

  it("falls back to the key's plain address (no stake part) when it doesn't", () => {
    const plain = approverShown(KEY, []);
    expect(plain.startsWith("addr_test1v")).toBe(true);
    expect(keyOf(plain)).toBe(KEY);
  });

  it("skips addresses of other keys and things that aren't addresses", () => {
    expect(approverShown(KEY, ["not an address", null, undefined, approverAddress("11".repeat(28)), ENTERED])).toBe(ENTERED);
  });
});

describe("actionToken: amounts are read in the open payroll's token", () => {
  const usd = { id: "usd", decimals: 6 };
  const odd = { id: "odd", decimals: 0 };
  it("uses the open payroll's token, not the Set up chooser's", () => {
    expect(actionToken({ token: odd }, usd)).toBe(odd);
  });
  it("falls back to the chooser when no payroll is open", () => {
    expect(actionToken(null, usd)).toBe(usd);
  });
});

describe("telling payrolls apart (header picker, My pay)", () => {
  it("names each by its team; the same name twice gets a number", () => {
    expect(distinctNames(["Northwind Studio", "Lakeside Café", "Northwind Studio"])).toEqual(["Northwind Studio", "Lakeside Café", "Northwind Studio (2)"]);
  });

  it("someone else's payroll keeps its warning label in the picker, never an address", () => {
    const labels = pickerLabels([
      { name: "Northwind Studio", mine: true },
      { name: NOT_MINE_LABEL, mine: false },
      { name: NOT_MINE_LABEL, mine: false },
    ]);
    expect(labels).toEqual(["Northwind Studio", NOT_MINE_LABEL, `${NOT_MINE_LABEL} (2)`]);
    expect(labels.some((l) => l.includes("addr"))).toBe(false);
  });
});

// My pay's "N people are paid ahead of you" left out someone whose stop is
// still to come (they keep earning until then and are paid first), and counted
// the same wallet's own earlier place on the payroll as someone else.
describe("paid ahead of you", () => {
  const DAY = 86_400_000;
  const NOW = 1_800_000_000_000;
  const addr = (k: string, stake?: string) => serializeAddressObj(pubKeyAddress(k.repeat(28), stake?.repeat(28)), 0);
  const payee = (k: string, over: Partial<Payee> = {}): Payee => ({ address: addr(k), amount: 100n, start: NOW - 20 * DAY, period: 7 * DAY, claimed: 0n, end: null, ...over });
  it("counts someone still paid, someone whose stop is still to come, and someone stopped but owed", () => {
    const list = [
      payee("11"), // paid, no stop
      payee("22", { end: NOW + 3 * DAY, claimed: 200n }), // Stopping: nothing owed today, but earns until then
      payee("33", { end: NOW - DAY }), // stopped, two weeks owed
      payee("44"), // me
    ];
    expect(aheadOfYou(list, 3, NOW)).toBe(3);
  });
  it("leaves out someone stopped with nothing owed and no payday before the stop", () => {
    expect(aheadOfYou([payee("33", { end: NOW - DAY, claimed: 200n }), payee("44")], 1, NOW)).toBe(0);
    // Stop pay's own stop: 10 minutes ahead (the tx's upper bound), no payday in it.
    expect(aheadOfYou([payee("33", { end: NOW + 600_000, claimed: 200n }), payee("44")], 1, NOW)).toBe(0);
  });
  it("doesn't count this wallet's own earlier place, even with a different stake part", () => {
    const me = payee("44");
    const meAgain = { ...payee("44"), address: addr("44", "55") };
    expect(aheadOfYou([payee("11"), meAgain, me], 2, NOW)).toBe(1);
  });
  it("walletKey: the signing key, the same with or without a stake part; not an address stands for itself", () => {
    expect(walletKey(addr("44"))).toBe("44".repeat(28));
    expect(walletKey(addr("44", "55"))).toBe("44".repeat(28));
    expect(walletKey("  not an address ")).toBe("not an address");
  });
});
