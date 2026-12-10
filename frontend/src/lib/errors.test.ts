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

  it("an unknown refusal still shows the ledger's own words", () => {
    const m = plainError(rejected("ApplyTxError (ConwayUtxowFailure (SomethingNewUTxO 42))"));
    expect(m).toContain("The network refused this payment.");
    expect(m).toContain("(Ledger: SomethingNewUTxO)");
  });

  it("a cause that isn't JSON is read as text", () => {
    const e = Object.assign(new Error("refused"), { code: "REJECTED", cause: new Error("BadInputsUTxO (fromList [...])") });
    expect(ledgerRefusal(e)).toContain("(Ledger: BadInputsUTxO)");
  });

  it("an unknown outcome says don't press again", () => {
    const e = Object.assign(new Error("…"), { code: "SUBMIT_FAILED" });
    expect(plainError(e)).toContain("Don't press the button again");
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
