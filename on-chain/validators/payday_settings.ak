//// Payday protocol fee settings: the ContractsLibrary settings validator with
//// a Payday-specific admissible-value predicate. See `spec/payday.md` §3.4.
////
//// Same shape as the library's reference `settings_typed` validator: it
//// dispatches to `contracts_library/settings/reference`. The only change is
//// `fee_settings_valid`: a value must decode as `FeeConfig` with a fee between
//// 0 and the 5% cap, so governance can never propose or apply a bad fee. Two
//// further guards: `apply_delay` must be at least one day, and the settings
//// UTxO can never be closed (pots depend on it).

use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/reference
use contracts_library/settings/types.{
  Close, MintRedeemer, SettingsDatum, SpendRedeemer,
} as settings_types
use payroll/rules
use payroll/types.{FeeConfig}

validator payday_settings(
  seed_utxo: OutputReference,
  propose_auth: Credential,
  apply_auth: Credential,
  apply_delay: Int,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<SettingsDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect apply_delay >= rules.min_fee_delay
    // Never closable: every pot reads this UTxO, and closing it would freeze
    // all claims (library warning on `validate_close`).
    expect redeemer != Close
    reference.reference_spend(
      propose_auth,
      apply_auth,
      apply_delay,
      datum,
      redeemer,
      own_ref,
      self,
      fee_settings_valid,
    )
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    // A fee change always gives teams at least a day's notice.
    expect apply_delay >= rules.min_fee_delay
    reference.reference_mint(
      seed_utxo,
      apply_auth,
      settings_token_name,
      redeemer,
      own_policy,
      self,
      fee_settings_valid,
    )
  }

  else(_) {
    fail
  }
}

/// Admissible settings value: a `FeeConfig` within the fee cap. Fails the
/// transaction (rather than returning `False`) on a value of another shape.
pub fn fee_settings_valid(value: Data) -> Bool {
  expect fee_config: FeeConfig = value
  rules.fee_bps_valid(fee_config.fee_bps)
}
