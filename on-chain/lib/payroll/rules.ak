//// Payday: pure rules (accrual, fees, value and datum checks).
//// See `spec/payday.md` §5. The validator in `validators/payday.ak` wires
//// these to a transaction.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Input, Output, OutputReference}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletConfig} as wallet_types
use payroll/types.{PayUnit, Payee}

/// Hard ceiling on the protocol fee: 5%. Enforced both when the fee settings
/// are written and when they are read, so no settings update can raise it.
pub const max_fee_bps = 500

pub const bps_denominator = 10000

/// Most payees one pot may hold, so every transaction on it stays well inside
/// the ledger's size and execution limits.
pub const max_payees = 30

/// Most entries in a team's member list. Keeps the N-of-M check cheap.
pub const max_members = 20

/// ADA a pot paying in ADA always keeps for its own min-UTxO (a full 30-payee
/// datum needs about 16 ADA).
pub const ada_pot_floor = 20_000_000

/// Shortest allowed delay before a fee change applies: one day.
pub const min_fee_delay = 86_400_000

/// Name of a pot's NFT: `blake2b_256(seed tx id ++ seed index as 2 bytes,
/// big-endian)`. Unique because the seed UTxO can be spent only once.
pub fn pot_token_name(seed: OutputReference) -> AssetName {
  blake2b_256(
    bytearray.concat(
      seed.transaction_id,
      bytearray.from_int_big_endian(seed.output_index, 2),
    ),
  )
}

/// Pay earned by time `t`: whole periods elapsed since `start`, up to `end` if
/// set, times `amount`. Floored, so a partial period earns nothing.
pub fn earned(payee: Payee, t: Int) -> Int {
  let until = when payee.end is {
    Some(end) ->
      if end < t {
        end
      } else {
        t
      }
    None -> t
  }
  if until <= payee.start {
    0
  } else {
    ( until - payee.start ) / payee.period * payee.amount
  }
}

/// Earned but not yet claimed at time `t`.
pub fn owed(payee: Payee, t: Int) -> Int {
  let o = earned(payee, t) - payee.claimed
  if o > 0 {
    o
  } else {
    0
  }
}

/// What the pot owes all payees at time `t`.
pub fn owed_total(payees: List<Payee>, t: Int) -> Int {
  list.foldl(payees, 0, fn(payee, acc) { acc + owed(payee, t) })
}

/// Protocol fee on a claim of `amount`, rounded down: the pot never pays more
/// than the rate.
pub fn protocol_fee(amount: Int, fee_bps: Int) -> Int {
  amount * fee_bps / bps_denominator
}

/// A claim must owe at least one unit of fee (so splitting a claim can't dodge
/// it), unless the rate is zero or the claim settles everything earned.
pub fn claim_size_ok(amount: Int, fee_bps: Int, settles: Bool) -> Bool {
  fee_bps == 0 || amount * fee_bps >= bps_denominator || settles
}

/// What must stay in the pot for one payee at time `t`: owed pay plus its fee
/// at the cap, so a later fee rise can't make it unpayable.
pub fn reserve(payee: Payee, t: Int) -> Int {
  let o = owed(payee, t)
  o + protocol_fee(o, max_fee_bps)
}

pub fn reserve_total(payees: List<Payee>, t: Int) -> Int {
  list.foldl(payees, 0, fn(payee, acc) { acc + reserve(payee, t) })
}

/// Reserve of the payees listed before `index` (the more senior ones).
pub fn reserve_before(payees: List<Payee>, index: Int, t: Int) -> Int {
  reserve_total(list.take(payees, index), t)
}

/// Extra pay units a pot must keep: the min-UTxO floor if it pays in ADA.
pub fn unit_floor(unit: PayUnit) -> Int {
  if unit.policy == assets.ada_policy_id {
    ada_pot_floor
  } else {
    0
  }
}

pub fn fee_bps_valid(fee_bps: Int) -> Bool {
  fee_bps >= 0 && fee_bps <= max_fee_bps
}

/// A team can act: `0 < threshold <=` distinct members, at most `max_members`.
pub fn team_valid(team: WalletConfig) -> Bool {
  and {
    list.length(team.members) <= max_members,
    team.threshold > 0,
    team.threshold <= list.length(list.unique(team.members)),
  }
}

/// At least `threshold` distinct members signed (ContractsLibrary smart wallet
/// M-of-N predicate).
pub fn team_signed(
  team: WalletConfig,
  signatories: List<VerificationKeyHash>,
) -> Bool {
  checks.members_signed(team.members, team.threshold, signatories)
}

/// At least one team member signed.
pub fn member_signed(
  team: WalletConfig,
  signatories: List<VerificationKeyHash>,
) -> Bool {
  list.any(team.members, fn(m) { list.has(signatories, m) })
}

/// ADA, or a native token that is not this script's own pot NFT policy.
pub fn unit_valid(unit: PayUnit, own_policy: PolicyId) -> Bool {
  if unit.policy == assets.ada_policy_id {
    unit.name == assets.ada_asset_name
  } else {
    unit.policy != own_policy
  }
}

/// Positive pay and period, non-negative claimed, and not paying into a pot.
pub fn payee_valid(payee: Payee, own_policy: PolicyId) -> Bool {
  and {
    payee.amount > 0,
    payee.period > 0,
    payee.claimed >= 0,
    payee.address.payment_credential != Script(own_policy),
  }
}

/// A payee as it must look when added: valid, nothing claimed, not cancelled.
pub fn payee_fresh(payee: Payee, own_policy: PolicyId) -> Bool {
  payee_valid(payee, own_policy) && payee.claimed == 0 && payee.end == None
}

/// Replace the element at `index` with `f(element)`. Fails if out of range.
pub fn update_at(xs: List<a>, index: Int, f: fn(a) -> a) -> List<a> {
  when xs is {
    [] -> fail @"index out of range"
    [x, ..rest] ->
      if index == 0 {
        [f(x), ..rest]
      } else {
        [x, ..update_at(rest, index - 1, f)]
      }
  }
}

/// Drop the element at `index`. Fails if out of range.
pub fn remove_at(xs: List<a>, index: Int) -> List<a> {
  when xs is {
    [] -> fail @"index out of range"
    [x, ..rest] ->
      if index == 0 {
        rest
      } else {
        [x, ..remove_at(rest, index - 1)]
      }
  }
}

/// A pot only ever holds ADA, its pay unit and its own NFT. Blocks token-spam
/// that would bloat the UTxO past the ledger's value-size limit.
pub fn is_clean(
  value: Assets,
  unit: PayUnit,
  own_policy: PolicyId,
  pot_name: AssetName,
) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (policy, name, _) = entry
      or {
        policy == assets.ada_policy_id,
        policy == unit.policy && name == unit.name,
        policy == own_policy && name == pot_name,
      }
    },
  )
}

/// Every asset of `before` is still in `after`, except that up to `release`
/// units of `unit` may have left. `release = 0` means nothing may leave.
pub fn keeps_value(
  after: Assets,
  before: Assets,
  unit: PayUnit,
  release: Int,
) -> Bool {
  list.all(
    assets.flatten(before),
    fn(entry) {
      let (policy, name, qty) = entry
      let allowance = if policy == unit.policy && name == unit.name {
        release
      } else {
        0
      }
      assets.quantity_of(after, policy, name) + allowance >= qty
    },
  )
}

/// Total `unit` paid to exactly `address` across `outputs`.
pub fn paid_to(outputs: List<Output>, address: Address, unit: PayUnit) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, acc) {
      if output.address == address {
        acc + assets.quantity_of(output.value, unit.policy, unit.name)
      } else {
        acc
      }
    },
  )
}

/// Exactly one input in the transaction sits at this script. One pot per
/// transaction rules out double satisfaction between pots.
pub fn single_pot_input(inputs: List<Input>, own_policy: PolicyId) -> Bool {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == Script(own_policy) },
  ) == 1
}

// ---------------------------------------------------------------- unit tests

fn test_payee(end: Option<Int>, claimed: Int) -> Payee {
  Payee {
    address: address.from_verification_key(
      #"0101010101010101010101010101010101010101010101010101010101",
    ),
    amount: 100,
    start: 1000,
    period: 100,
    claimed,
    end,
  }
}

test earned_zero_before_and_at_start() {
  earned(test_payee(None, 0), 0) == 0 && earned(test_payee(None, 0), 1000) == 0
}

test earned_counts_whole_periods_only() {
  earned(test_payee(None, 0), 1099) == 0 && earned(test_payee(None, 0), 1100) == 100 && earned(
    test_payee(None, 0),
    1350,
  ) == 300
}

test earned_stops_at_end() {
  earned(test_payee(Some(1250), 0), 5000) == 200
}

test owed_subtracts_claimed() {
  owed(test_payee(None, 200), 1350) == 100 && owed(test_payee(None, 300), 1350) == 0
}

test fee_rounds_down() {
  protocol_fee(10000, 50) == 50 && protocol_fee(19999, 50) == 99 && protocol_fee(
    1,
    50,
  ) == 0 && protocol_fee(1000, 0) == 0
}

test claim_size_needs_a_whole_fee_unit() {
  and {
    claim_size_ok(200, 50, False),
    !claim_size_ok(199, 50, False),
    claim_size_ok(199, 50, True),
    claim_size_ok(1, 0, False),
  }
}

test reserve_includes_capped_fee() {
  reserve(test_payee(None, 0), 1350) == 315 && reserve_before(
    [test_payee(None, 0), test_payee(None, 100)],
    1,
    1350,
  ) == 315
}

test team_needs_reachable_threshold() {
  let a = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"
  and {
    team_valid(WalletConfig { members: [a], threshold: 1 }),
    !team_valid(WalletConfig { members: [a, a], threshold: 2 }),
    !team_valid(WalletConfig { members: [a], threshold: 0 }),
  }
}

test update_and_remove_at() {
  update_at([1, 2, 3], 1, fn(x) { x * 10 }) == [1, 20, 3] && remove_at(
    [1, 2, 3],
    0,
  ) == [2, 3]
}

test update_at_out_of_range() fail {
  update_at([1], 1, fn(x) { x }) == [1]
}
