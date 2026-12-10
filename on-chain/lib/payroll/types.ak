//// Payday: on-chain state and actions. See `spec/payday.md` §3 and §4.

use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}
use contracts_library/smart_wallet/types.{WalletConfig} as wallet_types

/// The asset a pot pays salaries in. ADA is `PayUnit { policy: "", name: "" }`.
pub type PayUnit {
  policy: PolicyId,
  name: AssetName,
}

/// One person on the payroll.
pub type Payee {
  /// Where the pay goes. Its payment credential is also who may claim: a key
  /// signs, a script runs as a withdraw-0 (`contracts_library/authorization`).
  address: Address,
  /// Units of the pot's `PayUnit` earned per completed period.
  amount: Int,
  /// POSIX milliseconds at which the first period starts.
  start: Int,
  /// Length of one pay period in milliseconds.
  period: Int,
  /// Units already claimed, ever.
  claimed: Int,
  /// Set by `CancelPayee`: nothing accrues after this time.
  end: Option<Int>,
}

/// Datum of a payroll pot UTxO (the team treasury).
pub type PotDatum {
  /// M-of-N team, the smart-wallet library's own config type.
  team: WalletConfig,
  /// The asset salaries are paid in.
  unit: PayUnit,
  payees: List<Payee>,
}

/// The protocol fee, kept in the `current` field of a ContractsLibrary
/// settings UTxO and read as a reference input.
pub type FeeConfig {
  /// Fee in basis points of each claim, paid by the pot on top of the claim.
  fee_bps: Int,
  /// Where fees go.
  fee_address: Address,
}

/// Mint redeemer: create a pot (mint its NFT) or burn the NFT on `Close`.
pub type PotMint {
  Create { seed: OutputReference, out_ix: Int }
  Burn
}

/// Spend redeemer: every action on a pot.
pub type PotAction {
  /// Payee pulls `amount` of earned pay. Payee signs.
  Claim { index: Int, amount: Int }
  /// Any one team member adds pay units. Nothing else may change.
  TopUp
  /// Team quorum adds a payee starting no earlier than the tx's upper
  /// validity bound (no backpay), up to `max_payees`.
  AddPayee { payee: Payee }
  /// Team quorum stops a payee's pay at `end` (no earlier than the tx's upper
  /// validity bound). Pay earned up to `end` stays claimable.
  CancelPayee { index: Int, end: Int }
  /// Team quorum deletes a cancelled payee who has been paid in full.
  RemovePayee { index: Int }
  /// Team quorum takes funds out, leaving at least what payees are owed.
  Withdraw
  /// Team quorum (old and new) replaces the team.
  UpdateTeam { team: WalletConfig }
  /// Team quorum closes a pot that owes nothing, burning its NFT.
  Close
}
