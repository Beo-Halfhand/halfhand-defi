//// Tests for the Payday validators. Each test builds a whole transaction and
//// runs the validator on it, as the ledger would. `fail` tests assert that an
//// attack or mistake is rejected; the others are honest transactions.
////
//// Scenario: a pot paying in ADA, team of 3 with threshold 2, two payees
//// (Alice 100 ADA and Bob 50 ADA per period), start 1_000 ms, period 100 ms,
//// protocol fee 50 bps. At `now = 1_350` Alice has earned 300 ADA.

use aiken/collection/list
use aiken/fuzz
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{
  Address, Inline, StakeCredential, VerificationKey, from_verification_key,
}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/reference
use contracts_library/settings/types.{
  Close as SettingsClose, Propose, SettingsDatum,
} as settings_types
use contracts_library/smart_wallet/types.{WalletConfig} as wallet_types
use payday
use payday_settings
use payroll/rules
use payroll/types.{
  AddPayee, Burn, CancelPayee, Claim, Close, Create, FeeConfig, PayUnit, Payee,
  PotAction, PotDatum, RemovePayee, TopUp, UpdateTeam, Withdraw,
}

// ---------------------------------------------------------------- fixtures

const pot_hash = #"9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a"

const settings_policy =
  #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

const settings_token = "payday-fee"

const token_policy = #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

const m1 = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

const m2 = #"a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2"

const m3 = #"a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3"

const alice_key = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const bob_key = #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const carol_key = #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3"

const fee_key = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

const ada = 1_000_000

const bps = 50

fn own_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
    output_index: 0,
  }
}

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
    output_index: 1,
  }
}

fn pot_name() -> ByteArray {
  rules.pot_token_name(seed())
}

fn nft() -> Assets {
  assets.from_asset(pot_hash, pot_name(), 1)
}

fn key(k: ByteArray) -> Address {
  from_verification_key(k)
}

fn pot_address() -> Address {
  address.from_script(pot_hash)
}

fn ada_unit() -> PayUnit {
  PayUnit { policy: assets.ada_policy_id, name: assets.ada_asset_name }
}

fn token_unit() -> PayUnit {
  PayUnit { policy: token_policy, name: "USDM" }
}

fn team() -> WalletConfig {
  WalletConfig { members: [m1, m2, m3], threshold: 2 }
}

fn alice() -> Payee {
  Payee {
    address: key(alice_key),
    amount: 100 * ada,
    start: 1_000,
    period: 100,
    claimed: 0,
    end: None,
  }
}

fn bob() -> Payee {
  Payee { ..alice(), address: key(bob_key), amount: 50 * ada }
}

fn base_datum() -> PotDatum {
  PotDatum { team: team(), unit: ada_unit(), payees: [alice(), bob()] }
}

fn pot_value() -> Assets {
  assets.merge(assets.from_lovelace(10_000 * ada), nft())
}

fn pot_output(datum: PotDatum, value: Assets) -> Output {
  Output {
    address: pot_address(),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn pot_input(datum: PotDatum, value: Assets) -> Input {
  Input { output_reference: own_ref(), output: pot_output(datum, value) }
}

fn pay(to: Address, value: Assets) -> Output {
  Output { address: to, value, datum: NoDatum, reference_script: None }
}

fn settings_input(policy: ByteArray, fee_bps: Int) -> Input {
  let current: Data = FeeConfig { fee_bps, fee_address: key(fee_key) }
  Input {
    output_reference: OutputReference {
      transaction_id: #"5555555555555555555555555555555555555555555555555555555555555555",
      output_index: 0,
    },
    output: Output {
      address: address.from_script(policy),
      value: assets.merge(
        assets.from_lovelace(2 * ada),
        assets.from_asset(policy, settings_token, 1),
      ),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  signers: List<ByteArray>,
  lower: Int,
  upper: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    reference_inputs: [settings_input(settings_policy, bps)],
    outputs,
    extra_signatories: signers,
    validity_range: interval.between(lower, upper),
  }
}

fn spend(datum: PotDatum, action: PotAction, self: Transaction) -> Bool {
  payday.payday.spend(
    settings_policy,
    settings_token,
    Some(datum),
    action,
    own_ref(),
    self,
  )
}

fn with_claimed(datum: PotDatum, index: Int, amount: Int) -> PotDatum {
  PotDatum {
    ..datum,
    payees: rules.update_at(
      datum.payees,
      index,
      fn(p) { Payee { ..p, claimed: p.claimed + amount } },
    ),
  }
}

fn with_end(datum: PotDatum, index: Int, end: Int) -> PotDatum {
  PotDatum {
    ..datum,
    payees: rules.update_at(
      datum.payees,
      index,
      fn(p) { Payee { ..p, end: Some(end) } },
    ),
  }
}

fn minus_lovelace(value: Assets, n: Int) -> Assets {
  assets.add(value, assets.ada_policy_id, assets.ada_asset_name, -n)
}

// ---------------------------------------------------------------- claim

/// Alice claims `amount` from `datum` at time `now`, paying the fee to the fee
/// address. The honest shape every claim test starts from.
fn claim_tx_from(datum: PotDatum, amount: Int, now: Int) -> Transaction {
  let fee = rules.protocol_fee(amount, bps)
  tx(
    [pot_input(datum, pot_value())],
    [
      pot_output(
        with_claimed(datum, 0, amount),
        minus_lovelace(pot_value(), amount + fee),
      ),
      pay(key(alice_key), assets.from_lovelace(amount)),
      pay(key(fee_key), assets.from_lovelace(fee)),
    ],
    [alice_key],
    now,
    now + 50,
  )
}

fn claim_tx(amount: Int) -> Transaction {
  claim_tx_from(base_datum(), amount, 1_350)
}

fn claim(amount: Int, self: Transaction) -> Bool {
  spend(base_datum(), Claim { index: 0, amount }, self)
}

test claim_all_earned() {
  claim(300 * ada, claim_tx(300 * ada))
}

test claim_part_of_earned() {
  claim(100 * ada, claim_tx(100 * ada))
}

test claim_next_period_after_earlier_claim() {
  let datum = with_claimed(base_datum(), 0, 300 * ada)
  spend(
    datum,
    Claim { index: 0, amount: 100 * ada },
    claim_tx_from(datum, 100 * ada, 1_450),
  )
}

test claim_second_payee() {
  let fee = rules.protocol_fee(150 * ada, bps)
  let self = tx(
    [pot_input(base_datum(), pot_value())],
    [
      pot_output(
        with_claimed(base_datum(), 1, 150 * ada),
        minus_lovelace(pot_value(), 150 * ada + fee),
      ),
      pay(key(bob_key), assets.from_lovelace(150 * ada)),
      pay(key(fee_key), assets.from_lovelace(fee)),
    ],
    [bob_key],
    1_350,
    1_400,
  )
  spend(base_datum(), Claim { index: 1, amount: 150 * ada }, self)
}

test claim_in_native_token() {
  let datum = PotDatum { ..base_datum(), unit: token_unit() }
  let value = assets.merge(
    assets.merge(assets.from_lovelace(5 * ada), nft()),
    assets.from_asset(token_policy, "USDM", 10_000 * ada),
  )
  let fee = rules.protocol_fee(300 * ada, bps)
  let self = tx(
    [pot_input(datum, value)],
    [
      pot_output(
        with_claimed(datum, 0, 300 * ada),
        assets.add(value, token_policy, "USDM", -(300 * ada + fee)),
      ),
      pay(key(alice_key), assets.from_asset(token_policy, "USDM", 300 * ada)),
      pay(key(fee_key), assets.from_asset(token_policy, "USDM", fee)),
    ],
    [alice_key],
    1_350,
    1_400,
  )
  spend(datum, Claim { index: 0, amount: 300 * ada }, self)
}

test claim_native_token_fee_in_ada_fails() fail {
  let datum = PotDatum { ..base_datum(), unit: token_unit() }
  let value = assets.merge(
    assets.merge(assets.from_lovelace(5 * ada), nft()),
    assets.from_asset(token_policy, "USDM", 10_000 * ada),
  )
  let fee = rules.protocol_fee(300 * ada, bps)
  let self = tx(
    [pot_input(datum, value)],
    [
      pot_output(
        with_claimed(datum, 0, 300 * ada),
        assets.add(value, token_policy, "USDM", -300 * ada),
      ),
      pay(key(alice_key), assets.from_asset(token_policy, "USDM", 300 * ada)),
      // fee paid in ADA instead of the pot's unit
      pay(key(fee_key), assets.from_lovelace(fee)),
    ],
    [alice_key],
    1_350,
    1_400,
  )
  spend(datum, Claim { index: 0, amount: 300 * ada }, self)
}

test claim_wrong_signer_fails() fail {
  claim(
    300 * ada,
    Transaction { ..claim_tx(300 * ada), extra_signatories: [bob_key] },
  )
}

test team_pushes_pay_to_payee() {
  // A quorum may run payroll for a payee; the pay still goes to the payee.
  claim(
    300 * ada,
    Transaction { ..claim_tx(300 * ada), extra_signatories: [m1, m2] },
  )
}

test claim_by_one_member_fails() fail {
  claim(
    300 * ada,
    Transaction { ..claim_tx(300 * ada), extra_signatories: [m1] },
  )
}

test team_push_to_team_wallet_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, _to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      extra_signatories: [m1, m2],
      outputs: [cont, pay(key(m1), assets.from_lovelace(300 * ada)), fee],
    },
  )
}

test claim_before_start_fails() fail {
  claim(100 * ada, claim_tx_from(base_datum(), 100 * ada, 900))
}

test claim_inside_first_period_fails() fail {
  claim(100 * ada, claim_tx_from(base_datum(), 100 * ada, 1_099))
}

test claim_more_than_earned_fails() fail {
  claim(301 * ada, claim_tx(301 * ada))
}

test claim_zero_fails() fail {
  claim(0, claim_tx(0))
}

test claim_without_lower_bound_fails() fail {
  claim(
    300 * ada,
    Transaction {
      ..claim_tx(300 * ada),
      validity_range: interval.before(1_400),
    },
  )
}

test double_claim_fails() fail {
  // Alice already took the 300 ADA earned by 1_350; nothing new is earned.
  let datum = with_claimed(base_datum(), 0, 300 * ada)
  spend(
    datum,
    Claim { index: 0, amount: 100 * ada },
    claim_tx_from(datum, 100 * ada, 1_350),
  )
}

test fee_missing_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, _fee] = honest.outputs
  claim(300 * ada, Transaction { ..honest, outputs: [cont, to_alice] })
}

test fee_short_fails() fail {
  let honest = claim_tx(300 * ada)
  let fee = rules.protocol_fee(300 * ada, bps)
  expect [cont, to_alice, _fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [
        cont,
        to_alice,
        pay(key(fee_key), assets.from_lovelace(fee - 1)),
      ],
    },
  )
}

test fee_to_wrong_address_fails() fail {
  let honest = claim_tx(300 * ada)
  let fee = rules.protocol_fee(300 * ada, bps)
  expect [cont, to_alice, _fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [cont, to_alice, pay(key(carol_key), assets.from_lovelace(fee))],
    },
  )
}

test fee_to_fee_key_with_other_stake_fails() fail {
  let honest = claim_tx(300 * ada)
  let fee = rules.protocol_fee(300 * ada, bps)
  expect [cont, to_alice, _fee] = honest.outputs
  let fee_lookalike = Address {
    ..key(fee_key),
    stake_credential: Some(Inline(VerificationKey(carol_key))),
  }
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [cont, to_alice, pay(fee_lookalike, assets.from_lovelace(fee))],
    },
  )
}

test claim_fee_settings_missing_fails() fail {
  claim(300 * ada, Transaction { ..claim_tx(300 * ada), reference_inputs: [] })
}

test claim_fake_fee_settings_fails() fail {
  // A settings-shaped UTxO under a policy the attacker controls, with 0 fee.
  claim(
    300 * ada,
    Transaction {
      ..claim_tx(300 * ada),
      reference_inputs: [settings_input(token_policy, 0)],
    },
  )
}

test claim_fee_settings_over_cap_fails() fail {
  claim(
    300 * ada,
    Transaction {
      ..claim_tx(300 * ada),
      reference_inputs: [settings_input(settings_policy, rules.max_fee_bps + 1)],
    },
  )
}

test claim_pays_payee_short_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, _to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [cont, pay(key(alice_key), assets.from_lovelace(299 * ada)), fee],
    },
  )
}

test claim_pays_someone_else_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, _to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [cont, pay(key(carol_key), assets.from_lovelace(300 * ada)), fee],
    },
  )
}

test claim_takes_extra_from_pot_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [
        Output { ..cont, value: minus_lovelace(cont.value, 1) },
        to_alice,
        fee,
      ],
    },
  )
}

test claim_datum_not_updated_fails() fail {
  // Datum tampering: the claim is not recorded, so it could be repeated.
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [
        Output { ..cont, datum: InlineDatum(base_datum()) },
        to_alice,
        fee,
      ],
    },
  )
}

test claim_raises_own_salary_fails() fail {
  // Datum tampering: Alice records the claim but bumps her per-period amount.
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  let tampered = PotDatum {
    ..with_claimed(base_datum(), 0, 300 * ada),
    payees: [
      Payee { ..alice(), claimed: 300 * ada, amount: 1_000 * ada },
      bob(),
    ],
  }
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [Output { ..cont, datum: InlineDatum(tampered) }, to_alice, fee],
    },
  )
}

test claim_replaces_team_fails() fail {
  // Datum tampering: Alice makes herself the whole team.
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  let tampered = PotDatum {
    ..with_claimed(base_datum(), 0, 300 * ada),
    team: WalletConfig { members: [alice_key], threshold: 1 },
  }
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [Output { ..cont, datum: InlineDatum(tampered) }, to_alice, fee],
    },
  )
}

test claim_moves_pot_stake_credential_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  let moved = Address {
    ..pot_address(),
    stake_credential: Some(Inline(VerificationKey(alice_key))),
  }
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [Output { ..cont, address: moved }, to_alice, fee],
    },
  )
}

test claim_spams_junk_token_into_pot_fails() fail {
  let honest = claim_tx(300 * ada)
  expect [cont, to_alice, fee] = honest.outputs
  claim(
    300 * ada,
    Transaction {
      ..honest,
      outputs: [
        Output {
          ..cont,
          value: assets.add(cont.value, token_policy, "junk", 1),
        },
        to_alice,
        fee,
      ],
    },
  )
}

test claim_from_two_pots_at_once_fails() fail {
  // Double satisfaction: a second pot in the same transaction.
  let honest = claim_tx(300 * ada)
  let other_pot = Input {
    output_reference: OutputReference { ..own_ref(), output_index: 7 },
    output: pot_output(
      base_datum(),
      assets.merge(
        assets.from_lovelace(10_000 * ada),
        assets.from_asset(pot_hash, "other", 1),
      ),
    ),
  }
  claim(
    300 * ada,
    Transaction { ..honest, inputs: [other_pot, ..honest.inputs] },
  )
}

test claim_out_of_range_index_fails() fail {
  spend(
    base_datum(),
    Claim { index: 2, amount: 100 * ada },
    claim_tx(100 * ada),
  )
}

test spend_utxo_without_pot_nft_fails() fail {
  // A UTxO sent to the script address without the NFT is not a pot.
  let honest = claim_tx(300 * ada)
  let fake = Input {
    output_reference: own_ref(),
    output: pot_output(base_datum(), assets.from_lovelace(10_000 * ada)),
  }
  claim(300 * ada, Transaction { ..honest, inputs: [fake] })
}

// ---------------------------------------------------------------- cancel / remove

fn cancel_tx(end: Int, signers: List<ByteArray>) -> Transaction {
  tx(
    [pot_input(base_datum(), pot_value())],
    [pot_output(with_end(base_datum(), 0, end), pot_value())],
    signers,
    1_350,
    1_400,
  )
}

test cancel_payee() {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    cancel_tx(1_400, [m1, m2]),
  )
}

test cancel_payee_with_notice() {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 4_000 },
    cancel_tx(4_000, [m2, m3]),
  )
}

test cancel_backdated_skips_earned_pay_fails() fail {
  // The team tries to end Alice's pay at 1_100, wiping 200 ADA she has earned.
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_100 },
    cancel_tx(1_100, [m1, m2]),
  )
}

test cancel_without_upper_bound_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    Transaction {
      ..cancel_tx(1_400, [m1, m2]),
      validity_range: interval.after(1_350),
    },
  )
}

test cancel_without_quorum_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    cancel_tx(1_400, [m1]),
  )
}

test cancel_by_outsider_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    cancel_tx(1_400, [m1, carol_key, bob_key]),
  )
}

test cancel_already_cancelled_fails() fail {
  let datum = with_end(base_datum(), 0, 2_000)
  let self = tx(
    [pot_input(datum, pot_value())],
    [pot_output(with_end(datum, 0, 1_400), pot_value())],
    [m1, m2],
    1_350,
    1_400,
  )
  spend(datum, CancelPayee { index: 0, end: 1_400 }, self)
}

test cancelled_payee_claims_pay_earned_before_end() {
  // Cancelled at 1_400: Alice keeps 4 periods (400 ADA) and claims them later.
  let datum = with_end(base_datum(), 0, 1_400)
  spend(
    datum,
    Claim { index: 0, amount: 400 * ada },
    claim_tx_from(datum, 400 * ada, 9_000),
  )
}

test cancelled_payee_claims_past_end_fails() fail {
  // Draining through a removed payee: pay after the end date is not earned.
  let datum = with_end(base_datum(), 0, 1_400)
  spend(
    datum,
    Claim { index: 0, amount: 500 * ada },
    claim_tx_from(datum, 500 * ada, 9_000),
  )
}

fn settled_alice() -> PotDatum {
  with_claimed(with_end(base_datum(), 0, 1_400), 0, 400 * ada)
}

fn remove_tx(datum: PotDatum, signers: List<ByteArray>, now: Int) -> Transaction {
  tx(
    [pot_input(datum, pot_value())],
    [
      pot_output(
        PotDatum { ..datum, payees: rules.remove_at(datum.payees, 0) },
        pot_value(),
      ),
    ],
    signers,
    now,
    now + 50,
  )
}

test remove_settled_payee() {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    remove_tx(settled_alice(), [m1, m3], 2_000),
  )
}

test remove_payee_with_unpaid_earnings_fails() fail {
  let datum = with_claimed(with_end(base_datum(), 0, 1_400), 0, 300 * ada)
  spend(datum, RemovePayee { index: 0 }, remove_tx(datum, [m1, m2], 2_000))
}

test remove_payee_before_end_fails() fail {
  let datum = with_claimed(with_end(base_datum(), 0, 3_000), 0, 2_000 * ada)
  spend(datum, RemovePayee { index: 0 }, remove_tx(datum, [m1, m2], 2_000))
}

test remove_active_payee_fails() fail {
  let datum = with_claimed(base_datum(), 0, 300 * ada)
  spend(datum, RemovePayee { index: 0 }, remove_tx(datum, [m1, m2], 1_350))
}

test remove_payee_without_quorum_fails() fail {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    remove_tx(settled_alice(), [m1], 2_000),
  )
}

test removed_payee_cannot_claim_fails() fail {
  // After removal Bob is at index 0; Alice's signature cannot claim his pay.
  let datum = PotDatum { ..base_datum(), payees: [bob()] }
  spend(
    datum,
    Claim { index: 0, amount: 100 * ada },
    claim_tx_from(datum, 100 * ada, 1_350),
  )
}

// ---------------------------------------------------------------- add payee

fn carol() -> Payee {
  Payee { ..alice(), address: key(carol_key), amount: 80 * ada, start: 2_000 }
}

fn add_tx(new: Payee, signers: List<ByteArray>) -> Transaction {
  tx(
    [pot_input(base_datum(), pot_value())],
    [
      pot_output(
        PotDatum { ..base_datum(), payees: [alice(), bob(), new] },
        pot_value(),
      ),
    ],
    signers,
    1_350,
    1_400,
  )
}

test add_payee() {
  spend(base_datum(), AddPayee { payee: carol() }, add_tx(carol(), [m1, m2]))
}

test add_payee_backdated_fails() fail {
  // A backdated payee would compete for pay the others already earned.
  let backdated = Payee { ..carol(), start: 1_000 }
  spend(
    base_datum(),
    AddPayee { payee: backdated },
    add_tx(backdated, [m1, m2]),
  )
}

fn many_payees(n: Int) -> List<Payee> {
  if n == 0 {
    []
  } else {
    [Payee { ..alice(), amount: n * ada }, ..many_payees(n - 1)]
  }
}

test add_payee_over_cap_fails() fail {
  let full = PotDatum { ..base_datum(), payees: many_payees(rules.max_payees) }
  let self = tx(
    [pot_input(full, pot_value())],
    [
      pot_output(
        PotDatum { ..full, payees: list.concat(full.payees, [carol()]) },
        pot_value(),
      ),
    ],
    [m1, m2],
    1_350,
    1_400,
  )
  spend(full, AddPayee { payee: carol() }, self)
}

test claim_last_payee_of_full_pot() {
  // Budget check: a claim on the last of `max_payees` payees still validates.
  let full = PotDatum { ..base_datum(), payees: many_payees(rules.max_payees) }
  let last = rules.max_payees - 1
  let amount = 3 * ada
  let fee = rules.protocol_fee(amount, bps)
  let self = tx(
    [pot_input(full, pot_value())],
    [
      pot_output(
        with_claimed(full, last, amount),
        minus_lovelace(pot_value(), amount + fee),
      ),
      pay(key(alice_key), assets.from_lovelace(amount)),
      pay(key(fee_key), assets.from_lovelace(fee)),
    ],
    [alice_key],
    1_350,
    1_400,
  )
  spend(full, Claim { index: last, amount }, self)
}

test add_payee_without_quorum_fails() fail {
  // Payee list changed with one team signature (plus the new payee's).
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    add_tx(carol(), [m1, carol_key]),
  )
}

test add_payee_with_preclaimed_balance_fails() fail {
  let sneaky = Payee { ..carol(), claimed: -500 * ada }
  spend(base_datum(), AddPayee { payee: sneaky }, add_tx(sneaky, [m1, m2]))
}

test add_payee_already_cancelled_fails() fail {
  let odd = Payee { ..carol(), end: Some(1_000) }
  spend(base_datum(), AddPayee { payee: odd }, add_tx(odd, [m1, m2]))
}

test add_payee_zero_period_fails() fail {
  let odd = Payee { ..carol(), period: 0 }
  spend(base_datum(), AddPayee { payee: odd }, add_tx(odd, [m1, m2]))
}

test add_payee_paying_into_pot_fails() fail {
  let odd = Payee { ..carol(), address: pot_address() }
  spend(base_datum(), AddPayee { payee: odd }, add_tx(odd, [m1, m2]))
}

test add_payee_and_edit_another_fails() fail {
  // Datum tampering riding on a legitimate add: Bob's pay is cut.
  let self = tx(
    [pot_input(base_datum(), pot_value())],
    [
      pot_output(
        PotDatum {
          ..base_datum(),
          payees: [alice(), Payee { ..bob(), amount: 1 }, carol()],
        },
        pot_value(),
      ),
    ],
    [m1, m2],
    1_350,
    1_400,
  )
  spend(base_datum(), AddPayee { payee: carol() }, self)
}

test add_payee_and_take_funds_fails() fail {
  let honest = add_tx(carol(), [m1, m2])
  expect [cont] = honest.outputs
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    Transaction {
      ..honest,
      outputs: [
        Output { ..cont, value: minus_lovelace(cont.value, 1_000 * ada) },
      ],
    },
  )
}

// ---------------------------------------------------------------- top up

fn top_up_tx(datum_out: PotDatum, added: Int) -> Transaction {
  tx(
    [pot_input(base_datum(), pot_value())],
    [pot_output(datum_out, minus_lovelace(pot_value(), -added))],
    [m3],
    1_350,
    1_400,
  )
}

test top_up_by_one_member() {
  spend(base_datum(), TopUp, top_up_tx(base_datum(), 500 * ada))
}

test top_up_by_outsider_fails() fail {
  spend(
    base_datum(),
    TopUp,
    Transaction {
      ..top_up_tx(base_datum(), 500 * ada),
      extra_signatories: [carol_key],
    },
  )
}

test top_up_of_nothing_fails() fail {
  // A zero top-up only ties up the pot UTxO.
  spend(base_datum(), TopUp, top_up_tx(base_datum(), 0))
}

test top_up_that_edits_payroll_fails() fail {
  spend(
    base_datum(),
    TopUp,
    top_up_tx(PotDatum { ..base_datum(), payees: [alice()] }, 500 * ada),
  )
}

test top_up_that_takes_funds_fails() fail {
  spend(base_datum(), TopUp, top_up_tx(base_datum(), -1))
}

// ---------------------------------------------------------------- withdraw

/// At upper bound 1_400 the pot owes Alice 400 ADA and Bob 200 ADA. With fees at
/// the 5% cap (20 + 10) and the 20 ADA floor, 650 ADA must stay.
fn withdraw_tx(left_lovelace: Int, signers: List<ByteArray>) -> Transaction {
  tx(
    [pot_input(base_datum(), pot_value())],
    [
      pot_output(
        base_datum(),
        assets.merge(assets.from_lovelace(left_lovelace), nft()),
      ),
      pay(key(m1), assets.from_lovelace(10_000 * ada - left_lovelace)),
    ],
    signers,
    1_350,
    1_400,
  )
}

test withdraw_leaving_owed_pay() {
  spend(base_datum(), Withdraw, withdraw_tx(650 * ada, [m1, m2]))
}

test withdraw_leaving_owed_without_fee_reserve_fails() fail {
  // Leaving exactly the owed pay is not enough: the claims also pay fees and
  // the pot must keep its own min-UTxO.
  spend(base_datum(), Withdraw, withdraw_tx(600 * ada, [m1, m2]))
}

test withdraw_token_pot_needs_no_ada_floor() {
  let datum = PotDatum { ..base_datum(), unit: token_unit() }
  let before = assets.merge(
    assets.merge(assets.from_lovelace(5 * ada), nft()),
    assets.from_asset(token_policy, "USDM", 10_000 * ada),
  )
  let after = assets.merge(
    assets.merge(assets.from_lovelace(5 * ada), nft()),
    assets.from_asset(token_policy, "USDM", 630 * ada),
  )
  spend(
    datum,
    Withdraw,
    tx(
      [pot_input(datum, before)],
      [pot_output(datum, after)],
      [m1, m2],
      1_350,
      1_400,
    ),
  )
}

test withdraw_below_owed_pay_fails() fail {
  spend(base_datum(), Withdraw, withdraw_tx(650 * ada - 1, [m1, m2]))
}

test withdraw_without_quorum_fails() fail {
  spend(base_datum(), Withdraw, withdraw_tx(650 * ada, [m3]))
}

test withdraw_and_rewrite_payroll_fails() fail {
  let honest = withdraw_tx(650 * ada, [m1, m2])
  expect [cont, out] = honest.outputs
  spend(
    base_datum(),
    Withdraw,
    Transaction {
      ..honest,
      outputs: [
        Output {
          ..cont,
          datum: InlineDatum(PotDatum { ..base_datum(), payees: [] }),
        },
        out,
      ],
    },
  )
}

test withdraw_everything_by_dropping_nft_fails() fail {
  spend(
    base_datum(),
    Withdraw,
    tx(
      [pot_input(base_datum(), pot_value())],
      [pay(key(m1), pot_value())],
      [m1, m2],
      1_350,
      1_400,
    ),
  )
}

// ---------------------------------------------------------------- update team

fn new_team() -> WalletConfig {
  WalletConfig { members: [m1, carol_key], threshold: 2 }
}

fn team_tx(next: WalletConfig, signers: List<ByteArray>) -> Transaction {
  tx(
    [pot_input(base_datum(), pot_value())],
    [pot_output(PotDatum { ..base_datum(), team: next }, pot_value())],
    signers,
    1_350,
    1_400,
  )
}

test update_team() {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    team_tx(new_team(), [m1, m2, carol_key]),
  )
}

test update_team_without_old_quorum_fails() fail {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    team_tx(new_team(), [m1, carol_key]),
  )
}

test update_team_new_team_not_signing_fails() fail {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    team_tx(new_team(), [m1, m2]),
  )
}

test update_team_unreachable_threshold_fails() fail {
  let broken = WalletConfig { members: [m1, m2], threshold: 3 }
  spend(
    base_datum(),
    UpdateTeam { team: broken },
    team_tx(broken, [m1, m2, m3]),
  )
}

// ---------------------------------------------------------------- close

fn close_tx(datum: PotDatum, signers: List<ByteArray>, burn: Int) -> Transaction {
  Transaction {
    ..tx(
      [pot_input(datum, pot_value())],
      [pay(key(m1), minus_lovelace(pot_value(), 0))],
      signers,
      1_350,
      1_400,
    ),
    outputs: [pay(key(m1), assets.from_lovelace(10_000 * ada))],
    mint: assets.from_asset(pot_hash, pot_name(), burn),
  }
}

fn empty_pot() -> PotDatum {
  PotDatum { ..base_datum(), payees: [] }
}

test close_empty_pot() {
  let self = close_tx(empty_pot(), [m1, m2], -1)
  spend(empty_pot(), Close, self) && payday.payday.mint(
    settings_policy,
    settings_token,
    Burn,
    pot_hash,
    self,
  )
}

test close_with_settled_payees() {
  let datum = PotDatum {
    ..base_datum(),
    payees: [Payee { ..alice(), end: Some(1_400), claimed: 400 * ada }],
  }
  spend(datum, Close, close_tx(datum, [m1, m2], -1))
}

test close_with_owed_pay_fails() fail {
  spend(base_datum(), Close, close_tx(base_datum(), [m1, m2], -1))
}

test close_without_burning_nft_fails() fail {
  spend(empty_pot(), Close, close_tx(empty_pot(), [m1, m2], 0))
}

test close_without_quorum_fails() fail {
  spend(empty_pot(), Close, close_tx(empty_pot(), [m2], -1))
}

// ---------------------------------------------------------------- create (mint)

fn create_tx(
  datum: PotDatum,
  signers: List<ByteArray>,
  minted: Assets,
  to: Address,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed(),
        output: pay(key(m1), assets.from_lovelace(20_000 * ada)),
      },
    ],
    outputs: [Output { ..pot_output(datum, pot_value()), address: to }],
    mint: minted,
    extra_signatories: signers,
  }
}

fn create(self: Transaction) -> Bool {
  payday.payday.mint(
    settings_policy,
    settings_token,
    Create { seed: seed(), out_ix: 0 },
    pot_hash,
    self,
  )
}

test create_pot() {
  create(create_tx(base_datum(), [m1, m2], nft(), pot_address()))
}

test create_pot_in_native_token() {
  create(
    create_tx(
      PotDatum { ..base_datum(), unit: token_unit() },
      [m1, m3],
      nft(),
      pot_address(),
    ),
  )
}

test create_without_seed_fails() fail {
  create(
    Transaction {
      ..create_tx(base_datum(), [m1, m2], nft(), pot_address()),
      inputs: [],
    },
  )
}

test create_two_nfts_fails() fail {
  create(
    create_tx(
      base_datum(),
      [m1, m2],
      assets.from_asset(pot_hash, pot_name(), 2),
      pot_address(),
    ),
  )
}

test create_wrong_nft_name_fails() fail {
  create(
    create_tx(
      base_datum(),
      [m1, m2],
      assets.from_asset(pot_hash, "my-pot", 1),
      pot_address(),
    ),
  )
}

test create_with_preclaimed_payee_fails() fail {
  let datum = with_claimed(base_datum(), 0, 1)
  create(create_tx(datum, [m1, m2], nft(), pot_address()))
}

test create_without_team_quorum_fails() fail {
  create(create_tx(base_datum(), [m1], nft(), pot_address()))
}

test create_with_unreachable_threshold_fails() fail {
  let datum = PotDatum {
    ..base_datum(),
    team: WalletConfig { members: [m1], threshold: 2 },
  }
  create(create_tx(datum, [m1], nft(), pot_address()))
}

test create_paying_in_pot_nfts_fails() fail {
  let datum = PotDatum {
    ..base_datum(),
    unit: PayUnit { policy: pot_hash, name: "x" },
  }
  create(create_tx(datum, [m1, m2], nft(), pot_address()))
}

test create_at_other_address_fails() fail {
  create(create_tx(base_datum(), [m1, m2], nft(), key(m1)))
}

// ---------------------------------------------------------------- fee settings

test fee_settings_accept_valid_fee() {
  let ok: Data = FeeConfig { fee_bps: 50, fee_address: key(fee_key) }
  let zero: Data = FeeConfig { fee_bps: 0, fee_address: key(fee_key) }
  let cap: Data = FeeConfig {
    fee_bps: rules.max_fee_bps,
    fee_address: key(fee_key),
  }
  payday_settings.fee_settings_valid(ok) && payday_settings.fee_settings_valid(
    zero,
  ) && payday_settings.fee_settings_valid(cap)
}

test fee_settings_reject_over_cap() {
  let over: Data = FeeConfig {
    fee_bps: rules.max_fee_bps + 1,
    fee_address: key(fee_key),
  }
  !payday_settings.fee_settings_valid(over)
}

test fee_settings_reject_negative() {
  let neg: Data = FeeConfig { fee_bps: -1, fee_address: key(fee_key) }
  !payday_settings.fee_settings_valid(neg)
}

test fee_settings_reject_wrong_shape() fail {
  let junk: Data = 42
  payday_settings.fee_settings_valid(junk)
}

// ---------------------------------------------------------------- properties

/// An honest-shaped claim succeeds exactly when it is within what was earned.
test prop_claim_accepted_iff_earned(
  case via fuzz.tuple(fuzz.int_between(0, 3_000), fuzz.int_between(1, 3_000)),
) {
  let (now, units) = case
  let amount = units * ada / 10
  let earned = rules.earned(alice(), now)
  let expected = amount <= earned
  fuzz.label_when(expected, @"accepted", @"rejected")
  claim(amount, claim_tx_from(base_datum(), amount, now)) == expected
}

/// The fee is the claim times the rate, rounded down by less than one unit.
test prop_fee_rounds_down_by_less_than_one(
  case via fuzz.tuple(
    fuzz.int_between(0, 1_000_000_000_000),
    fuzz.int_between(0, 500),
  ),
) {
  let (amount, fee_bps) = case
  let fee = rules.protocol_fee(amount, fee_bps)
  fee * 10_000 <= amount * fee_bps && amount * fee_bps < ( fee + 1 ) * 10_000
}

/// Pay earned never goes down as time passes, and stops at the end date.
test prop_earned_monotone(
  case via fuzz.tuple(fuzz.int_between(0, 10_000), fuzz.int_between(0, 10_000)),
) {
  let (a, b) = case
  let p = Payee { ..alice(), end: Some(4_000) }
  let (t1, t2) = if a <= b {
    (a, b)
  } else {
    (b, a)
  }
  rules.earned(p, t1) <= rules.earned(p, t2) && rules.earned(p, t2) <= rules.earned(
    p,
    4_000,
  )
}

// ---------------------------------------------------------------- claim order, minimum claims, team size, fee settings

/// Payee at `index`, signing with `signer`, claims `amount` from a pot holding
/// `value`, with validity range [lower, upper].
fn claim_by(
  datum: PotDatum,
  value: Assets,
  index: Int,
  signer: ByteArray,
  amount: Int,
  lower: Int,
  upper: Int,
) -> Bool {
  let fee = rules.protocol_fee(amount, bps)
  let self = tx(
    [pot_input(datum, value)],
    [
      pot_output(
        with_claimed(datum, index, amount),
        minus_lovelace(value, amount + fee),
      ),
      pay(key(signer), assets.from_lovelace(amount)),
      pay(key(fee_key), assets.from_lovelace(fee)),
    ],
    [signer],
    lower,
    upper,
  )
  spend(datum, Claim { index, amount }, self)
}

/// A team-added payee with a 1 ms period and a huge salary, starting now.
fn with_sock_puppet() -> PotDatum {
  let puppet = Payee {
    ..alice(),
    address: key(carol_key),
    amount: 9_900 * ada,
    start: 1_400,
    period: 1,
  }
  PotDatum { ..base_datum(), payees: [alice(), bob(), puppet] }
}

test sock_puppet_drains_earned_pay_fails() fail {
  // One ms after starting, the puppet has "earned" 9_900 ADA and tries to take
  // it, leaving 50.5 ADA while Alice and Bob are owed 600 ADA.
  claim_by(
    with_sock_puppet(),
    pot_value(),
    2,
    carol_key,
    9_900 * ada,
    1_401,
    1_451,
  )
}

test new_payee_claims_above_senior_reserve() {
  // Taking 9_000 ADA leaves 955 ADA, above the 630 ADA reserved for seniors.
  claim_by(
    with_sock_puppet(),
    pot_value(),
    2,
    carol_key,
    9_000 * ada,
    1_401,
    1_451,
  )
}

fn short_pot() -> Assets {
  assets.merge(assets.from_lovelace(300 * ada), nft())
}

test senior_payee_claims_from_short_pot() {
  claim_by(base_datum(), short_pot(), 0, alice_key, 290 * ada, 1_350, 1_400)
}

test junior_payee_waits_while_pot_is_short_fails() fail {
  claim_by(base_datum(), short_pot(), 1, bob_key, 100 * ada, 1_350, 1_400)
}

test claim_too_small_to_owe_a_fee_fails() fail {
  // 199 lovelace at 50 bps owes 0.995 of a unit: split claims would dodge fees.
  claim_by(base_datum(), pot_value(), 0, alice_key, 199, 1_350, 1_400)
}

test final_dust_claim_settles_without_fee() {
  let datum = with_claimed(base_datum(), 0, 300 * ada - 199)
  claim_by(datum, pot_value(), 0, alice_key, 199, 1_350, 1_400)
}

fn many_members(n: Int) -> List<ByteArray> {
  if n == 0 {
    []
  } else {
    [
      bytearray.push(
        #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
        n,
      ),
      ..many_members(n - 1)
    ]
  }
}

test create_with_max_members() {
  let members = many_members(rules.max_members)
  expect [first, ..] = members
  let datum = PotDatum {
    ..base_datum(),
    team: WalletConfig { members, threshold: 1 },
  }
  create(create_tx(datum, [first], nft(), pot_address()))
}

test create_with_too_many_members_fails() fail {
  let members = many_members(rules.max_members + 1)
  expect [first, ..] = members
  let datum = PotDatum {
    ..base_datum(),
    team: WalletConfig { members, threshold: 1 },
  }
  create(create_tx(datum, [first], nft(), pot_address()))
}

// Fee settings guards. propose_auth = m1, apply_auth = m2.

const day = 86_400_000

fn settings_ref() -> OutputReference {
  settings_input(settings_policy, bps).output_reference
}

fn settings_spend(
  delay: Int,
  redeemer: settings_types.SpendRedeemer,
  self: Transaction,
) -> Bool {
  payday_settings.payday_settings.spend(
    seed(),
    VerificationKey(m1),
    VerificationKey(m2),
    delay,
    settings_token,
    Some(
      SettingsDatum { current: settings_fee(bps), next: None, next_apply: None },
    ),
    redeemer,
    settings_ref(),
    self,
  )
}

fn settings_fee(fee_bps: Int) -> Data {
  let fee: Data = FeeConfig { fee_bps, fee_address: key(fee_key) }
  fee
}

fn close_settings_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [settings_input(settings_policy, bps)],
    mint: assets.from_asset(settings_policy, settings_token, -1),
    extra_signatories: [m2],
  }
}

test library_settings_close_would_pass() {
  // Control: the plain library rule lets apply_auth close the settings...
  reference.reference_spend(
    VerificationKey(m1),
    VerificationKey(m2),
    day,
    Some(
      SettingsDatum { current: settings_fee(bps), next: None, next_apply: None },
    ),
    SettingsClose,
    settings_ref(),
    close_settings_tx(),
    payday_settings.fee_settings_valid,
  )
}

test fee_settings_cannot_be_closed_fails() fail {
  // ...but Payday's settings refuse, so no one can freeze every pot's claims.
  settings_spend(day, SettingsClose, close_settings_tx())
}

fn propose_tx(delay: Int) -> Transaction {
  let input = settings_input(settings_policy, bps)
  let proposed = SettingsDatum {
    current: settings_fee(bps),
    next: Some(settings_fee(100)),
    next_apply: Some(10_000 + delay),
  }
  Transaction {
    ..placeholder,
    inputs: [input],
    outputs: [Output { ..input.output, datum: InlineDatum(proposed) }],
    extra_signatories: [m1],
    validity_range: interval.between(9_000, 10_000),
  }
}

test fee_change_proposal_with_a_day_notice() {
  settings_spend(day, Propose { out_ix: 0 }, propose_tx(day))
}

test fee_settings_with_short_delay_fails() fail {
  // A deployment with no delay would let a fee rise apply instantly.
  settings_spend(0, Propose { out_ix: 0 }, propose_tx(0))
}

// ---------------------------------------------------------------- stake credential pinning
//
// The pot's continuing output must keep the pot's FULL address, stake part
// included (`expect_continuation` in payday.ak: `cont.address ==
// own_output.address`). Otherwise whoever builds a claim or top-up could put
// their own stake key on the pot and collect the staking rewards on its ADA.
// Every action that keeps the pot alive is checked four ways: honest on a
// staked pot (passes), stake hijacked from an unstaked pot, stake swapped on
// a staked pot, and stake stripped (all fail). Close burns the NFT and leaves
// no pot, so it has no continuing output to hijack.

fn thief_stake() -> Option<StakeCredential> {
  Some(Inline(VerificationKey(carol_key)))
}

fn team_stake() -> Option<StakeCredential> {
  Some(Inline(VerificationKey(m1)))
}

fn pot_staked_with(stake: Option<StakeCredential>) -> Address {
  Address { ..pot_address(), stake_credential: stake }
}

/// Put the pot input at `input_at` and the continuing pot output at
/// `output_at`; nothing else in the transaction changes.
fn relocate(
  self: Transaction,
  input_at: Address,
  output_at: Address,
) -> Transaction {
  Transaction {
    ..self,
    inputs: list.map(
      self.inputs,
      fn(i) {
        if i.output.address == pot_address() {
          Input { ..i, output: Output { ..i.output, address: input_at } }
        } else {
          i
        }
      },
    ),
    outputs: list.map(
      self.outputs,
      fn(o) {
        if o.address == pot_address() {
          Output { ..o, address: output_at }
        } else {
          o
        }
      },
    ),
  }
}

fn keep_stake(self: Transaction) -> Transaction {
  relocate(self, pot_staked_with(team_stake()), pot_staked_with(team_stake()))
}

fn hijack_unstaked(self: Transaction) -> Transaction {
  relocate(self, pot_address(), pot_staked_with(thief_stake()))
}

fn swap_stake(self: Transaction) -> Transaction {
  relocate(self, pot_staked_with(team_stake()), pot_staked_with(thief_stake()))
}

fn strip_stake(self: Transaction) -> Transaction {
  relocate(self, pot_staked_with(team_stake()), pot_address())
}

// Claim (the claimant builds the transaction)
test staked_pot_claim_keeps_stake() {
  claim(300 * ada, keep_stake(claim_tx(300 * ada)))
}

test claim_hijacks_pot_stake_fails() fail {
  claim(300 * ada, hijack_unstaked(claim_tx(300 * ada)))
}

test claim_swaps_pot_stake_fails() fail {
  claim(300 * ada, swap_stake(claim_tx(300 * ada)))
}

test claim_strips_pot_stake_fails() fail {
  claim(300 * ada, strip_stake(claim_tx(300 * ada)))
}

// Top-up (any one member builds it)
test staked_pot_top_up_keeps_stake() {
  spend(base_datum(), TopUp, keep_stake(top_up_tx(base_datum(), 500 * ada)))
}

test top_up_hijacks_pot_stake_fails() fail {
  spend(
    base_datum(),
    TopUp,
    hijack_unstaked(top_up_tx(base_datum(), 500 * ada)),
  )
}

test top_up_swaps_pot_stake_fails() fail {
  spend(base_datum(), TopUp, swap_stake(top_up_tx(base_datum(), 500 * ada)))
}

test top_up_strips_pot_stake_fails() fail {
  spend(base_datum(), TopUp, strip_stake(top_up_tx(base_datum(), 500 * ada)))
}

// Withdraw
test staked_pot_withdraw_keeps_stake() {
  spend(base_datum(), Withdraw, keep_stake(withdraw_tx(650 * ada, [m1, m2])))
}

test withdraw_hijacks_pot_stake_fails() fail {
  spend(
    base_datum(),
    Withdraw,
    hijack_unstaked(withdraw_tx(650 * ada, [m1, m2])),
  )
}

test withdraw_swaps_pot_stake_fails() fail {
  spend(base_datum(), Withdraw, swap_stake(withdraw_tx(650 * ada, [m1, m2])))
}

test withdraw_strips_pot_stake_fails() fail {
  spend(base_datum(), Withdraw, strip_stake(withdraw_tx(650 * ada, [m1, m2])))
}

// Stop pay (cancel)
test staked_pot_cancel_keeps_stake() {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    keep_stake(cancel_tx(1_400, [m1, m2])),
  )
}

test cancel_hijacks_pot_stake_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    hijack_unstaked(cancel_tx(1_400, [m1, m2])),
  )
}

test cancel_swaps_pot_stake_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    swap_stake(cancel_tx(1_400, [m1, m2])),
  )
}

test cancel_strips_pot_stake_fails() fail {
  spend(
    base_datum(),
    CancelPayee { index: 0, end: 1_400 },
    strip_stake(cancel_tx(1_400, [m1, m2])),
  )
}

// Remove a settled payee
test staked_pot_remove_keeps_stake() {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    keep_stake(remove_tx(settled_alice(), [m1, m3], 2_000)),
  )
}

test remove_hijacks_pot_stake_fails() fail {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    hijack_unstaked(remove_tx(settled_alice(), [m1, m3], 2_000)),
  )
}

test remove_swaps_pot_stake_fails() fail {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    swap_stake(remove_tx(settled_alice(), [m1, m3], 2_000)),
  )
}

test remove_strips_pot_stake_fails() fail {
  spend(
    settled_alice(),
    RemovePayee { index: 0 },
    strip_stake(remove_tx(settled_alice(), [m1, m3], 2_000)),
  )
}

// Add a payee
test staked_pot_add_payee_keeps_stake() {
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    keep_stake(add_tx(carol(), [m1, m2])),
  )
}

test add_payee_hijacks_pot_stake_fails() fail {
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    hijack_unstaked(add_tx(carol(), [m1, m2])),
  )
}

test add_payee_swaps_pot_stake_fails() fail {
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    swap_stake(add_tx(carol(), [m1, m2])),
  )
}

test add_payee_strips_pot_stake_fails() fail {
  spend(
    base_datum(),
    AddPayee { payee: carol() },
    strip_stake(add_tx(carol(), [m1, m2])),
  )
}

// Change the team
test staked_pot_update_team_keeps_stake() {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    keep_stake(team_tx(new_team(), [m1, m2, carol_key])),
  )
}

test update_team_hijacks_pot_stake_fails() fail {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    hijack_unstaked(team_tx(new_team(), [m1, m2, carol_key])),
  )
}

test update_team_swaps_pot_stake_fails() fail {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    swap_stake(team_tx(new_team(), [m1, m2, carol_key])),
  )
}

test update_team_strips_pot_stake_fails() fail {
  spend(
    base_datum(),
    UpdateTeam { team: new_team() },
    strip_stake(team_tx(new_team(), [m1, m2, carol_key])),
  )
}
