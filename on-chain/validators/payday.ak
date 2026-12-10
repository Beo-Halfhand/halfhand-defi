//// Payday: team treasury and payroll. See `spec/payday.md`.
////
//// One multivalidator. The mint handler creates a pot (one-shot NFT, seeded by
//// a spent UTxO) and burns it on close; the spend handler guards the pot. All
//// pots share this script's address and are told apart by their NFT.
////
//// Built on ContractsLibrary (`contracts-library-aiken` v0.2.0):
//// - `authorization.is_authorized`: who may claim (key or script payee);
//// - `smart_wallet/checks.members_signed` + `WalletConfig`: the M-of-N team;
//// - `settings/utils.get_settings_datum`: the protocol fee, read from a
////   settings UTxO (see `validators/payday_settings.ak`).

use aiken/collection/dict
use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization
use contracts_library/settings/utils as settings_utils
use payroll/rules
use payroll/types.{
  AddPayee, Burn, CancelPayee, Claim, Close, Create, FeeConfig, Payee, PotAction,
  PotDatum, PotMint, RemovePayee, TopUp, UpdateTeam, Withdraw,
}

/// `settings_policy` / `settings_token_name` locate the protocol fee settings
/// UTxO. They are parameters, never datum or redeemer fields, as the settings
/// library requires: whoever could choose them could choose the fee.
validator payday(settings_policy: PolicyId, settings_token_name: AssetName) {
  mint(redeemer: PotMint, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Create { seed, out_ix } -> validate_create(seed, out_ix, own_policy, self)
      // The NFT leaves a pot only through `Close`, which checks the team, so
      // a bare burn needs no further authorization.
      Burn -> {
        expect [Pair(_, qty)] = self.mint
          |> assets.tokens(own_policy)
          |> dict.to_pairs()
        qty == -1
      }
    }
  }

  spend(
    datum: Option<PotDatum>,
    redeemer: PotAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    let own_output = own_input.output
    expect Script(own_hash) = own_output.address.payment_credential
    // One pot per transaction (anti double satisfaction).
    expect rules.single_pot_input(self.inputs, own_hash)
    // Only a genuine pot (holding exactly its NFT) can be spent.
    expect [Pair(pot_name, 1)] = own_output.value
      |> assets.tokens(own_hash)
      |> dict.to_pairs()
    // Lazy: only the actions that need the team pay for the check.
    let team_ok = fn() { rules.team_signed(datum.team, self.extra_signatories) }

    when redeemer is {
      Close -> {
        expect Finite(upper) = self.validity_range.upper_bound.bound_type
        expect [Pair(burned, qty)] = self.mint
          |> assets.tokens(own_hash)
          |> dict.to_pairs()
        and {
          team_ok(),
          burned == pot_name,
          qty == -1,
          rules.owed_total(datum.payees, upper) == 0,
        }
      }
      _ -> {
        let cont = expect_continuation(
          self.outputs,
          own_output,
          own_hash,
          pot_name,
          datum,
        )
        when redeemer is {
          Claim { index, amount } -> {
            expect Some(payee) = list.at(datum.payees, index)
            expect Finite(now) = self.validity_range.lower_bound.bound_type
            expect Finite(upper) = self.validity_range.upper_bound.bound_type
            let fee_config = read_fee(
              self,
              settings_policy,
              settings_token_name,
            )
            let fee = rules.protocol_fee(amount, fee_config.fee_bps)
            let new_datum = PotDatum {
              ..datum,
              payees: rules.update_at(
                datum.payees,
                index,
                fn(p) { Payee { ..p, claimed: p.claimed + amount } },
              ),
            }
            let fee_to_payee = if fee_config.fee_address == payee.address {
              fee
            } else {
              0
            }
            let earned = rules.earned(payee, now)
            let unit = datum.unit
            and {
              // The payee pulls, or a team quorum pushes (to the payee's own
              // address, checked below).
              or {
                authorization.is_authorized(
                  payee.address.payment_credential,
                  self.extra_signatories,
                  self.withdrawals,
                ),
                team_ok(),
              },
              amount > 0,
              payee.claimed + amount <= earned,
              // No fee-rounding games: a claim owes at least one unit of fee,
              // unless it settles everything earned so far.
              rules.claim_size_ok(
                amount,
                fee_config.fee_bps,
                payee.claimed + amount == earned,
              ),
              // Seniority: what earlier payees are owed (with fees) stays in
              // the pot, so a newer payee can never take it.
              assets.quantity_of(cont.value, unit.policy, unit.name) >= rules.reserve_before(
                datum.payees,
                index,
                upper,
              ),
              datum_is(cont, new_datum),
              rules.keeps_value(
                cont.value,
                own_output.value,
                datum.unit,
                amount + fee,
              ),
              rules.paid_to(self.outputs, payee.address, datum.unit) >= amount + fee_to_payee,
              rules.paid_to(self.outputs, fee_config.fee_address, datum.unit) >= fee,
            }
          }

          TopUp -> {
            let unit = datum.unit
            and {
              // Any one member may add funds; outsiders cannot tie up the pot.
              rules.member_signed(datum.team, self.extra_signatories),
              datum_is(cont, datum),
              rules.keeps_value(cont.value, own_output.value, unit, 0),
              assets.quantity_of(cont.value, unit.policy, unit.name) > assets.quantity_of(
                own_output.value,
                unit.policy,
                unit.name,
              ),
            }
          }

          AddPayee { payee } -> {
            expect Finite(upper) = self.validity_range.upper_bound.bound_type
            and {
              team_ok(),
              rules.payee_fresh(payee, own_hash),
              // No backpay: a new payee cannot compete for pay already earned
              // by others.
              payee.start >= upper,
              list.length(datum.payees) < rules.max_payees,
              datum_is(
                cont,
                PotDatum { ..datum, payees: list.concat(datum.payees, [payee]) },
              ),
              rules.keeps_value(cont.value, own_output.value, datum.unit, 0),
            }
          }

          CancelPayee { index, end } -> {
            expect Finite(upper) = self.validity_range.upper_bound.bound_type
            expect Some(payee) = list.at(datum.payees, index)
            and {
              team_ok(),
              payee.end == None,
              // Cannot be backdated: the earliest allowed end is the latest
              // moment this transaction could land.
              end >= upper,
              datum_is(
                cont,
                PotDatum {
                  ..datum,
                  payees: rules.update_at(
                    datum.payees,
                    index,
                    fn(p) { Payee { ..p, end: Some(end) } },
                  ),
                },
              ),
              rules.keeps_value(cont.value, own_output.value, datum.unit, 0),
            }
          }

          RemovePayee { index } -> {
            expect Finite(now) = self.validity_range.lower_bound.bound_type
            expect Some(payee) = list.at(datum.payees, index)
            expect Some(end) = payee.end
            and {
              team_ok(),
              // Nothing more can accrue, and everything earned was claimed.
              end <= now,
              payee.claimed >= rules.earned(payee, end),
              datum_is(
                cont,
                PotDatum {
                  ..datum,
                  payees: rules.remove_at(datum.payees, index),
                },
              ),
              rules.keeps_value(cont.value, own_output.value, datum.unit, 0),
            }
          }

          Withdraw -> {
            expect Finite(upper) = self.validity_range.upper_bound.bound_type
            let unit = datum.unit
            and {
              team_ok(),
              datum_is(cont, datum),
              // Everything owed, plus its fee at the cap, plus (ADA pots) a
              // floor for the pot's own min-UTxO.
              assets.quantity_of(cont.value, unit.policy, unit.name) >= rules.reserve_total(
                datum.payees,
                upper,
              ) + rules.unit_floor(unit),
            }
          }

          UpdateTeam { team } -> and {
              team_ok(),
              rules.team_valid(team),
              // The new team must be able to act, or funds could be orphaned.
              rules.team_signed(team, self.extra_signatories),
              datum_is(cont, PotDatum { ..datum, team }),
              rules.keeps_value(cont.value, own_output.value, datum.unit, 0),
            }

          Close -> fail @"unreachable"
        }
      }
    }
  }

  else(_) {
    fail
  }
}

/// A new pot: seed spent, exactly its NFT minted, and the output at `out_ix`
/// is a well-formed pot at this script holding that NFT. The team must sign,
/// which also proves its threshold can be met.
fn validate_create(
  seed: OutputReference,
  out_ix: Int,
  own_policy: PolicyId,
  self: Transaction,
) -> Bool {
  let pot_name = rules.pot_token_name(seed)
  expect Some(_) = find_input(self.inputs, seed)
  expect [Pair(minted, qty)] = self.mint
    |> assets.tokens(own_policy)
    |> dict.to_pairs()
  expect Some(output) = list.at(self.outputs, out_ix)
  expect InlineDatum(raw) = output.datum
  expect datum: PotDatum = raw
  and {
    minted == pot_name,
    qty == 1,
    output.address.payment_credential == Script(own_policy),
    output.reference_script == None,
    assets.quantity_of(output.value, own_policy, pot_name) == 1,
    rules.is_clean(output.value, datum.unit, own_policy, pot_name),
    rules.team_valid(datum.team),
    rules.team_signed(datum.team, self.extra_signatories),
    rules.unit_valid(datum.unit, own_policy),
    list.length(datum.payees) <= rules.max_payees,
    list.all(datum.payees, fn(p) { rules.payee_fresh(p, own_policy) }),
  }
}

/// The single output carrying this pot's NFT. It must stay at the same full
/// address, carry no reference script and hold only ADA, the pay unit and the
/// NFT. Its datum is checked by the caller.
fn expect_continuation(
  outputs: List<Output>,
  own_output: Output,
  own_hash: PolicyId,
  pot_name: AssetName,
  datum: PotDatum,
) -> Output {
  expect [cont] = list.filter(
    outputs,
    fn(o) { assets.quantity_of(o.value, own_hash, pot_name) > 0 },
  )
  expect cont.address == own_output.address
  expect cont.reference_script == None
  expect assets.quantity_of(cont.value, own_hash, pot_name) == 1
  expect rules.is_clean(cont.value, datum.unit, own_hash, pot_name)
  cont
}

/// The continuation carries exactly `expected` as an inline datum.
fn datum_is(cont: Output, expected: PotDatum) -> Bool {
  let data: Data = expected
  cont.datum == InlineDatum(data)
}

/// The protocol fee from the settings reference input, re-checked against the
/// hard cap.
fn read_fee(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> FeeConfig {
  let settings = settings_utils.get_settings_datum(
    self,
    settings_policy,
    settings_token_name,
  )
  expect fee_config: FeeConfig = settings.current
  expect rules.fee_bps_valid(fee_config.fee_bps)
  fee_config
}
