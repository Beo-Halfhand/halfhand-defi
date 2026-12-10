import { deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { approverAddress, defaultPayrollId, fundBlocked, keyOf, NOT_MINE_LABEL, orderPayrolls } from "./payrolls";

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
