# Payday: team treasury and payroll

## 1. Overview

A team of M members, N of whom must sign (N-of-M), keeps a **pot**: a treasury
UTxO that holds the payroll funds in one asset (ADA or a native token) and the
payroll itself. Each **payee** earns a fixed `amount` per `period` from a
`start` time. Payees **pull** their own pay whenever they like:

```
claimable(t) = whole periods elapsed by t × amount − already claimed
```

The team adds and cancels payees, tops up and withdraws, and changes its own
membership. Cancelling a payee stops future pay but never touches pay already
earned. If a pot runs short, payees are paid in list order (seniority): a
payee can only take money not needed for what earlier payees have earned. Every claim pays a **protocol fee** (basis points of the claim, read
from a settings UTxO) to the protocol's fee address, enforced on chain.

## 2. Actors

| Actor | Who | Can do |
|---|---|---|
| Team | `members` (at most 20) with a `threshold` (smart-wallet `WalletConfig`) | With N-of-M signatures: create a pot, add/cancel/remove payees, push a payee's earned pay to them, withdraw surplus, change the team, close. Any one member: top up. |
| Payee | Owner of the payee's address payment credential (key signature, or a script run as a withdraw-0) | Claim earned pay, to their own address. |
| Protocol | `propose_auth` / `apply_auth` of the fee settings UTxO | Change the fee rate and fee address, after at least a day's delay, within the 5% cap. Cannot close the settings. |

## 3. State

### 3.1 Pot UTxO

Sits at the address of the `payday` script (all pots share it). Holds:

- exactly 1 **pot NFT** under the `payday` policy (its identity);
- the pay asset (`unit`), and ADA for the min-UTxO;
- nothing else (no other tokens, no reference script);
- an inline `PotDatum`.

```
PotDatum  = Constr 0 [ team: WalletConfig, unit: PayUnit, payees: List<Payee> ]
WalletConfig = Constr 0 [ members: List<VerificationKeyHash>, threshold: Int ]   -- ContractsLibrary type
PayUnit   = Constr 0 [ policy: ByteArray, name: ByteArray ]                       -- ADA = ("", "")
Payee     = Constr 0 [ address: Address, amount: Int, start: Int (POSIX ms),
                       period: Int (ms), claimed: Int, end: Option<Int> ]
```

`Option` is `Some = Constr 0 [x]`, `None = Constr 1 []`.

### 3.2 Pot NFT name

`blake2b_256(seed.transaction_id ++ seed.output_index as 2 bytes, big-endian)`,
where `seed` is a UTxO spent by the creating transaction. The seed can be
spent once, so the name is unique.

### 3.3 Accrual

```
until      = min(t, end)              -- t if end is None
earned(t)  = 0                                        if until <= start
           = floor((until − start) / period) × amount otherwise
owed(t)    = max(0, earned(t) − claimed)
```

A partial period earns nothing. `earned` never decreases as `t` grows and stops
at `end`.

What must stay in a pot for a payee, so their owed pay can still be claimed
even after the fee rises to the cap:

```
reserve(t)          = owed(t) + floor(owed(t) × 500 / 10 000)
reserve_before(i,t) = Σ reserve(t) over payees at positions 0 .. i−1
floor_units         = 20 ADA if the pot pays in ADA (its own min-UTxO), else 0
```

### 3.4 Fee settings UTxO

A ContractsLibrary settings instance (`payday_settings` validator) whose
`SettingsDatum.current` is:

```
FeeConfig = Constr 0 [ fee_bps: Int, fee_address: Address ]
```

The settings validator only admits a `FeeConfig` with `0 <= fee_bps <= 500`.
Changes go through the library's propose → wait `apply_delay` → apply flow,
and `apply_delay` must be at least one day, so teams see a fee change before it
takes effect. The settings UTxO can never be closed: every claim reads it.

## 4. Validators

### 4.1 `payday` (mint + spend, one script hash)

Parameters (applied once at deployment, never from a datum or redeemer):
`settings_policy: PolicyId`, `settings_token_name: AssetName`, which locate the
fee settings UTxO.

**Mint redeemer** `PotMint`:

| # | Constructor | Rule |
|---|---|---|
| 0 | `Create { seed, out_ix }` | `seed` is spent; exactly 1 token named from `seed` is minted under this policy; output `out_ix` is at this script, holds that NFT once, has an inline `PotDatum` and no reference script, holds only ADA/unit/NFT; team is valid (`0 < threshold <= distinct members`, at most 20 members) and N-of-M signed; unit is ADA or a token not of this policy; at most 30 payees, each fresh (amount > 0, period > 0, claimed = 0, end = None, not paying into this script). |
| 1 | `Burn` | Exactly one token under this policy, quantity −1. Safe alone: the NFT can only leave a pot through `Close`. |

`Create` puts no bound on a payee's `start`: a payroll can begin with people
whose start is in the past, so pay they already earned (whole periods since
`start`) is claimable at once (back pay). Nobody else is on the pot yet, so
nobody's earned pay is at stake. `AddPayee` later still requires
`start >= u` (§4.1). The app limits back pay at creation to 90 days; the
contract does not.

**Spend redeemer** `PotAction`. Every action first checks: the spent UTxO holds
exactly one token of this policy (the pot NFT); it is the **only** input at this
script in the transaction. Every action but `Close` requires exactly one output
holding the NFT (the continuation), at the **same full address**, with no
reference script, holding only ADA/unit/NFT, and with the inline datum stated
below (compared exactly).

| # | Constructor | Signed by | Time | Continuation datum | Value rule |
|---|---|---|---|---|---|
| 0 | `Claim { index, amount }` | payee at `index`, **or** N-of-M (push) | `now` = finite lower bound; finite upper bound `u` | `claimed += amount` for that payee, all else equal | pot may lose at most `amount + fee` of the unit and nothing else; unit left `>= reserve_before(index, u)`; `>= amount` unit paid to the payee's exact address; `>= fee` unit paid to the fee address |
| 1 | `TopUp` | any 1 member | none | unchanged | nothing leaves; unit strictly increases |
| 2 | `AddPayee { payee }` | N-of-M | finite upper bound `u` | `payees ++ [payee]` | nothing leaves |
| 3 | `CancelPayee { index, end }` | N-of-M | finite upper bound `u` | that payee's `end = Some(end)` | nothing leaves |
| 4 | `RemovePayee { index }` | N-of-M | `now` = finite lower bound | that payee deleted | nothing leaves |
| 5 | `Withdraw` | N-of-M | finite upper bound `u` | unchanged | unit left in pot `>= Σ reserve(u) + floor_units` |
| 6 | `UpdateTeam { team }` | N-of-M of old team **and** of new team | none | `team` replaced | nothing leaves |
| 7 | `Close` | N-of-M | finite upper bound `u` | (no continuation) | `Σ owed(u) == 0`; the pot NFT is burned (−1) |

Extra conditions:

- `Claim`: `amount > 0` and `claimed + amount <= earned(now)`. The claim must
  owe at least one unit of fee (`amount × fee_bps >= 10 000`) unless the rate
  is 0 or the claim brings `claimed` up to `earned(now)`. If the fee address
  equals the payee address, that address must receive `amount + fee`.
- Seniority (`reserve_before`): a claim may only spend what earlier payees
  don't need. The payee at index 0 can always claim; a payee added later can
  never take pay already earned by those before them.
- `AddPayee`: the payee is fresh (see `Create`), `payee.start >= u` (no
  backpay), and the pot has fewer than 30 payees.
- `CancelPayee`: the payee has no `end` yet, and `end >= u`: a cancel can't be
  backdated to before the moment the transaction can land.
- `RemovePayee`: the payee has `end = Some(e)` with `e <= now` and
  `claimed >= earned(e)`: nothing more can accrue and nothing is owed.
- `UpdateTeam`: the new team is valid.

### 4.2 `payday_settings` (mint + spend)

The ContractsLibrary settings validator (`contracts_library/settings/reference`),
parameterized exactly like the library's reference `settings_typed`:
`seed_utxo`, `propose_auth`, `apply_auth`, `apply_delay`, `settings_token_name`.
Differences from the library reference:

- admissible-value predicate: a value must decode as `FeeConfig` within the cap;
- both handlers require `apply_delay >= 86 400 000` (one day);
- the `Close` spend always fails (the library warns never to close settings
  others depend on).
 Redeemers are the library's:
spend `Propose { out_ix } = 0 | Apply { out_ix } = 1 | Close = 2`;
mint `Mint { out_ix } = 0 | Burn = 1`.

## 5. The fee rule

```
fee = floor(amount × fee_bps / 10 000)
```

- Paid **by the pot, on top of** the claim: the payee receives the full
  `amount`. Withdraw reserves each payee's fee at the cap, so it is always
  there. The ADA the fee's output needs to exist comes from the wallet that
  builds the claim (see §6 off-chain notes), and goes to `fee_address` too.
- Paid in the pot's unit, to `fee_address` exactly (payment and stake
  credential).
- Read from the settings UTxO as a **reference input**, located by its NFT
  under the `settings_policy` parameter; a missing or forged settings UTxO
  fails the claim.
- `fee_bps` is capped at 500 (5%) twice: by the settings validator on write and
  by `payday` on read.
- Rounding down means the pot never pays above the rate. To stop claims being
  split to dodge the fee, a claim must owe at least one whole unit of fee,
  except the final claim that settles what is earned.

## 6. Transactions (who signs what)

| Transaction | Inputs | Outputs | Mint | Signers |
|---|---|---|---|---|
| Deploy fee settings (once) | settings seed | settings UTxO (NFT + `SettingsDatum{current: FeeConfig}`) | settings NFT +1 | `apply_auth` |
| Create pot | seed (any team wallet UTxO) | pot at `out_ix` | pot NFT +1 | N-of-M team |
| Claim | pot | pot′, payee, fee; ref input: fee settings | | payee, or N-of-M |
| Top up | pot | pot′ (more unit) | | 1 member |
| Add / cancel / remove payee | pot | pot′ | | N-of-M |
| Withdraw | pot | pot′ (≥ owed), anywhere | | N-of-M |
| Update team | pot | pot′ | | N-of-M old + N-of-M new |
| Close | pot | anywhere | pot NFT −1 | N-of-M |
| Change fee | settings | settings′ (propose, then apply after ≥ 1 day) | | `propose_auth`, then `apply_auth` |

Off-chain notes:

- Deploy `payday_settings` first; its policy id and token name are the
  `payday` parameters. Put `payday` on chain as a reference script (≈6 KB).
- Min-UTxO ADA for the payee and fee outputs (and for a token pot's own UTxO)
  comes from the transaction builder's wallet, not from the pot's pay unit.
  Each output carries exactly the ledger minimum for its size (`minCoin`),
  never a rounded-up constant. On a claim the payee's wallet builds the
  transaction, so the ADA on the fee output (about 1.2 ADA on a token pot; on
  an ADA pot, what a small fee lacks of the minimum) leaves the payee's wallet
  for the fee address. The app shows that amount before the payee claims.
- Set the claim's validity lower bound close to the current time (claims
  count earned pay up to it) and its upper bound close too (senior reserves
  are counted up to it). The ledger checks the bounds against its newest
  block, not the clock, and blocks can be a minute apart: open the window
  (`Claim`, `RemovePayee`, and the claim quote) at the clock less 20 s or the
  newest block's time, whichever is earlier, so it is never in the ledger's
  future (`OutsideValidityIntervalUTxO` with the ledger's slot before
  `invalidBefore`, preprod 12-11). Close it 10 minutes after the clock, like
  every other transaction (below).
- Recompute indexes after a `RemovePayee`; check a new payee can actually sign
  or run their script before adding them.
- Pots are found by NFT. Before trusting one, check the `payday` parameters
  point at the genuine fee settings.
- Build only from wallet UTxOs the chain confirms are unspent at their
  address (off-chain `payer.ts`). A browser wallet can list a coin the ledger
  doesn't have (already spent, or the collateral return of a transaction
  whose scripts passed, which is never created); the builder's local script
  check passes it, and the ledger refuses the transaction with
  `BadInputsUTxO`, on every retry (preprod, 12-10).
- Give every transaction a short upper validity bound, also the ones whose
  rule needs none (`Create`, `TopUp`; the validator doesn't read it there).
  Off-chain sets it 10 minutes after the clock at build time (`UPPER_MS`;
  `upperMs` changes it). The window starts before the wallet signs, and
  Preprod can go more than 2 minutes without a block: with 2 minutes, two
  payments expired unsent (bot runs 32 and 37, 12-12). The cost: an added
  person starts, and a stop takes effect, 10 minutes out; a claim holds the
  pay of people listed earlier up to 10 minutes ahead (the app's funding
  plan counts the same window, `HOLD_AHEAD_MS`); and an unclear send takes
  up to about 12 minutes to call "didn't go through". A bound must stay
  inside the time the node can place ahead of its newest block (about 3k/f
  slots: 36 hours on Preprod and mainnet, 5 minutes on the default Yaci
  devnet, where 10 minutes is refused with `TimeTranslationPastHorizon`).
  The app's devnet build keeps 2 minutes (frontend `lib/txWindow.ts`).
  If a send's result is unclear (the submit's outcome is unknown, or it isn't
  found in a block in time), it may still land. Until it is found, or the
  chain's tip passes that bound, or the pot it spends moves to another
  transaction, the app treats it as possibly landing and builds nothing new
  (frontend `lib/send.ts`, `lib/watch.ts`). `RemovePayee` has only a lower
  bound; for it, the pot moving settles the question.

## 7. Invariants

1. **Earned pay is protected.** No team action reduces any payee's `owed`
   below what it was: cancel can't be backdated, withdraw leaves every
   payee's owed pay plus its capped fee (plus the ADA floor), remove and close
   need `owed = 0`, and no team action edits `claimed`, `amount`, `start` or
   `period` of an existing payee. A payee added later can't claim what earlier
   payees are owed (seniority), so adding a payee can't drain earned pay.
   This is about the number owed. Whether it can be collected when the pot
   is short depends on list order: a payee listed earlier, earning later,
   is paid first (SECURITY.md, known limits).
2. **No one is paid more than earned.** Total claimed by a payee never exceeds
   `earned` at the claim's lower bound, which is never later than real time.
3. **Every claim pays the fee.** No claim validates without paying the fee
   address the fee computed from the current settings.
4. **Only the team changes the payroll.** Every datum change except `Claim`'s
   own `claimed` bump needs N-of-M.
5. **Pots are genuine and isolated.** Only NFT-bearing UTxOs are pots; one pot
   per transaction; the pot keeps its full address and holds only ADA, its unit
   and its NFT.
6. **The team can always act.** The threshold is reachable at creation and on
   every team change (the new team signs). If a payee can never claim (lost
   key), the team can push their pay to their address, so the pot can still
   be settled and closed.
7. **Fees can't trap funds.** The fee settings can't be closed, can't exceed
   5%, and can't change with less than a day's notice. Not yet held by the
   contract: `fee_settings_valid` doesn't check that `fee_address` is an
   address an output can reach. The off-chain encoders refuse one
   (`feeAddress.ts` in deploy and off-chain); the contract check comes after
   the hackathon (SECURITY.md, known limits).

Known limits, accepted for this version, are listed in
[`../SECURITY.md`](../SECURITY.md).

## 8. What comes from ContractsLibrary

Library: [`input-output-hk/contracts-library`](https://github.com/input-output-hk/contracts-library),
Aiken package `input-output-hk/contracts-library-aiken` v0.2.0.

| Library piece | How Payday uses it |
|---|---|
| **Settings**: `settings/reference` (`reference_spend`, `reference_mint`), `SettingsDatum`, propose/apply delay | Used whole for the protocol fee. `payday_settings` is the library's reference settings validator with a `FeeConfig` predicate plugged into its `validate_datum` hook. |
| **Settings**: `settings/utils.get_settings_datum` | How `payday` reads the fee (reference input, located by NFT, policy as a parameter). |
| **Smart wallet**: `WalletConfig`, `checks.members_signed` | The team type and the N-of-M check, unchanged. |
| **Authorization**: `authorization.is_authorized` | Who may claim: a key payee signs; a script payee (multisig, DAO, smart wallet) runs as a withdraw-0. |
| **Vesting** (`vesting/linear`) | Patterns, not code: time is read from the validity range's finite lower bound; accrual is floored; one-shot seed NFTs identify instances; continuations keep the full address and stay "clean" (only listed assets). |
| **One-shot NFT pattern** (settings, smart wallet mint) | Pot creation: seed UTxO spent, one NFT, mint and spend in one script. |

What is new: the pot itself (payroll datum, step accrual, pull claims, cancel
that keeps earned pay, withdraw that reserves owed pay) and the on-chain fee.

Why not use the smart-wallet or vesting validators as they are:

- The smart wallet's `Spend` always requires N-of-M signatures. Payees must
  pull pay without the team signing, so payroll funds can't sit in a smart
  wallet UTxO.
- Linear vesting releases continuously over a fixed window, its datum can never
  change (no adding or cancelling payees), and its `Cancel` hands the locker
  everything left, **including vested but unclaimed** funds. Payroll needs step
  periods, an open end, and a cancel that keeps earned pay.
