import { describe, expect, it } from "vitest";

import { ledgerRefusal, plainError } from "./errors";

// What Mesh throws when the provider answers a submit with HTTP 400: a
// TxPlanError REJECTED, the provider's answer (Mesh's parseHttpError: a JSON
// string) as its `cause`. The data is a cardano-node ApplyTxError.
const rejected = (ledger: string) =>
  Object.assign(new Error("the ledger refused the transaction, and no delivery of it by this object may have gone through; … Do not build another transaction to retry it: …"), {
    code: "REJECTED",
    cause: JSON.stringify({
      data: { error: "Bad Request", message: ledger, status_code: 400 },
      headers: {},
      status: 400,
    }),
  });
const BAD_INPUTS =
  '"transaction submit error ShelleyTxValidationError ShelleyBasedEraConway (ApplyTxError (ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (fromList [TxIn (TxId {unTxId = SafeHash \\"c0ffee01\\"}) (TxIx {unTxIx = 2})]))) :| []))"';

describe("errors: the ledger's reason, in plain words", () => {
  it("names a coin the network doesn't have (the 12-10 deposit), and keeps the don't-retry guard", () => {
    const m = plainError(rejected(BAD_INPUTS));
    expect(m).toContain("The network refused this payment: your wallet offered a coin the network doesn't have");
    expect(m).toContain("Nothing was sent");
    expect(m).toContain("Refresh the page before you try again");
    expect(m).toContain("don't press the button again");
    expect(m).toContain("(Ledger: BadInputsUTxO)");
    expect(m).not.toContain("Something went wrong");
  });

  it("reads other ledger failures too", () => {
    expect(plainError(rejected("ApplyTxError (ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO (Mismatch …)))"))).toContain("the network fee was too small");
    expect(plainError(rejected("… (OutsideValidityIntervalUTxO …)"))).toContain("its time window had closed");
  });

  // Preprod bot run 2, 12-11: the node's own words. Its slot (…103) is before the window opens (…105).
  const window = (before: string, after: string, slot: string) =>
    `"{\\"contents\\":{\\"era\\":\\"ShelleyBasedEraConway\\",\\"error\\":[\\"ConwayUtxowFailure (UtxoFailure (OutsideValidityIntervalUTxO (ValidityInterval {invalidBefore = ${before}, invalidHereafter = ${after}}) (SlotNo ${slot})))\\"],\\"kind\\":\\"ShelleyTxValidationError\\"}}"`;
  it("too early (the network's newest block is before the window opens): it hasn't caught up; wait a minute and collect again", () => {
    const m = plainError(rejected(window("SJust (SlotNo 141333105)", "SJust (SlotNo 141333244)", "141333103")));
    expect(m).toContain("The network hasn't caught up yet");
    expect(m).toContain("Nothing was sent and no money moved");
    expect(m).toContain("Wait a minute and collect again");
    expect(m).not.toContain("too late");
    expect(m).not.toContain("had closed");
    expect(m).toContain("(Ledger: OutsideValidityIntervalUTxO, too early)");
  });
  it("too late (past the window's close) and unreadable windows keep the closed-window words", () => {
    for (const late of [
      window("SJust (SlotNo 100)", "SJust (SlotNo 200)", "200"),
      window("SNothing", "SJust (SlotNo 200)", "250"),
      '"… (OutsideValidityIntervalUTxO …)"',
    ]) {
      const m = plainError(rejected(late));
      expect(m).toContain("its time window had closed");
      expect(m).not.toContain("hasn't caught up");
    }
  });

  it("an unknown refusal still shows the ledger's own words", () => {
    const m = plainError(rejected("ApplyTxError (ConwayUtxowFailure (SomethingNewUTxO 42))"));
    expect(m).toContain("The network refused this payment.");
    expect(m).toContain("(Ledger: SomethingNewUTxO)");
  });

  it("a cause that isn't JSON is read as text", () => {
    const e = Object.assign(new Error("refused"), { code: "REJECTED", cause: new Error("BadInputsUTxO (fromList [...])") });
    expect(ledgerRefusal(e)).toContain("(Ledger: BadInputsUTxO)");
  });

  it("an unknown outcome says it may still go through and not to send again", () => {
    const e = Object.assign(new Error("…"), { code: "SUBMIT_FAILED" });
    expect(plainError(e)).toContain("It may still go through");
    expect(plainError(e)).toContain("Don't send it again");
  });

  // Mesh 2.0.1's own messages for these codes (TxPlanError in @meshsdk/transaction).
  const NO_REBUILD = "Do not build another transaction to retry it: a new build may select other inputs, and both may land.";
  const planError = (code: string, message: string) => Object.assign(new Error(message), { name: "TxPlanError", code });

  it("CONFIRM_TIMEOUT: plain words, may still land, don't send again (not Mesh's raw text)", () => {
    const m = plainError(planError("CONFIRM_TIMEOUT", `the transaction was not found in a block within 120000 ms: this does not mean that it will not land, and the same call looks again. ${NO_REBUILD}`));
    expect(m).toContain("hasn't recorded this payment yet");
    expect(m).toContain("It may still go through");
    expect(m).toContain("Don't send it again");
    expect(m).not.toContain("Something went wrong");
    expect(m).not.toContain("120000");
  });

  it("CANNOT_OBSERVE: plain words, may have gone through", () => {
    const m = plainError(planError("CANNOT_OBSERVE", "the provider cannot search for a transaction (fetchTxInfo): use another provider"));
    expect(m).toContain("may have gone through");
    expect(m).toContain("Don't send it again");
    expect(m).not.toContain("fetchTxInfo");
  });

  it("SCRIPT_FAILED: the collateral was used; never 'turn collateral on'", () => {
    const m = plainError(planError("SCRIPT_FAILED", "the transaction is in a block with is_valid = false: a script failed and the collateral was taken"));
    expect(m).toContain("PayDay's contract refused it");
    expect(m).toContain("safety deposit (collateral) was used");
    expect(m).not.toMatch(/turned on|turn it on|settings/);
  });

  it("a plain collateral error (not SCRIPT_FAILED) still says how to turn it on", () => {
    expect(plainError(new Error("no collateral set in the wallet"))).toContain("turned on");
  });

  it("leaves other errors as they were", () => {
    expect(ledgerRefusal(new Error("x"))).toBeNull();
    expect(plainError({ code: 2, info: "user declined" })).toContain("You cancelled");
  });
});

describe("errors: the real node's answer to the 12-10 deposit shape (Yaci devnet, cardano-node)", () => {
  // Verbatim from the devnet test that funds a pot from a wallet listing a
  // collateral return that was never created (payday.devnet.test.ts).
  const NODE =
    '{"contents":{"contents":{"contents":{"era":"ShelleyBasedEraConway","error":["ConwayUtxowFailure (UtxoFailure (InsufficientCollateral (DeltaCoin (-4025982)) (Coin 488783)))","ConwayUtxowFailure (UtxoFailure (IncorrectTotalCollateralField (DeltaCoin (-4025982)) (Coin 488783)))","ConwayUtxowFailure (UtxoFailure NoCollateralInputs)","ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (NonEmptySet (fromList [TxIn (TxId {unTxId = SafeHash \\"b1a008c1\\"}) (TxIx {unTxIx = 2})]))))"],"kind":"ShelleyTxValidationError"},"tag":"TxValidationErrorInCardanoMode"},"tag":"TxCmdTxSubmitValidationError"},"tag":"TxSubmitFail"}';

  it("leads with the coin that isn't there, and names every failure", () => {
    const m = plainError(rejected(NODE));
    expect(m).toContain("your wallet offered a coin the network doesn't have");
    expect(m).toContain("BadInputsUTxO");
    expect(m).toContain("NoCollateralInputs");
    expect(m).toContain("InsufficientCollateral");
    expect(m).toContain("IncorrectTotalCollateralField");
    expect(m).not.toMatch(/Ledger: .*UtxowFailure/);
  });
});

describe("not enough in the wallet (not Mesh's raw 'are missing' error)", () => {
  const short = (unit: string, missing: bigint, available: bigint) =>
    Object.assign(new Error(`${missing} of ${unit} are missing: the transaction takes ${missing + available}, and ${available} are available`), {
      code: "INSUFFICIENT_FUNDS",
      details: { unit, missing, required: missing + available, available },
    });
  it("ADA: plain words, roughly how much more", () => {
    const t = plainError(short("lovelace", 3_210_000n, 2_000_000n));
    expect(t).toBe(
      "Your wallet doesn't have enough tADA for this: every transaction pays a small network fee in tADA, and some tADA travels with each payment. About 3.3 tADA more is needed. Nothing was sent.",
    );
  });
  it("another currency: no raw unit ids or base units", () => {
    const t = plainError(short("abcd".repeat(14) + "7064555344", 10_000_000n, 1_000_000_000n));
    expect(t).toMatch(/^Your wallet doesn't have enough/);
    expect(t).not.toMatch(/abcd|missing|1000000000/);
  });
});

describe("the wallet switched accounts behind the app's back", () => {
  it("passes the check's own sentence through", () => {
    const e = Object.assign(new Error("Your wallet switched accounts since you connected (it now signs as addr_test1qq…abcd). Nothing was sent."), { code: "ACCOUNT_SWITCHED" });
    expect(plainError(e)).toBe(e.message);
  });
});

describe("a 429 wrapped in a read's message (Preprod bot run 16, 12-12)", () => {
  it("reads as the network being busy, not as raw JSON", () => {
    const err = new Error('mint: fetching the outputs of 3fdd4309 failed: {"data":"","headers":{"content-length":"2"},"status":429}');
    expect(plainError(err)).toBe("The network is busy. Wait a minute and try again.");
  });
});
