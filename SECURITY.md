# Security

Threats to the PayDay validators (`on-chain/validators/payday.ak`,
`on-chain/validators/payday_settings.ak`), one line each: the threat, the check
that blocks it, and the test in `on-chain/validators/payday.test.ak` that shows
the attack failing. Full rules: [`spec/payday.md`](spec/payday.md).

## Threats and checks

| Threat | Blocked by | Test |
|---|---|---|
| Someone other than the payee claims their pay | Claim requires the payee's payment credential (`authorization.is_authorized`) or a team quorum, and pays only the payee's address | `claim_wrong_signer_fails`, `claim_by_one_member_fails`, `team_push_to_team_wallet_fails` |
| Claim before the start date | `earned` is 0 until a whole period has passed since `start` | `claim_before_start_fails`, `claim_inside_first_period_fails` |
| Claim more than earned | `claimed + amount <= earned(now)` | `claim_more_than_earned_fails`, `prop_claim_accepted_iff_earned` |
| Claim with a time in the future | `now` is the validity range's finite lower bound, which the ledger keeps at or before real time | `claim_without_lower_bound_fails` |
| Double claim of the same pay | The continuation datum must record `claimed += amount` exactly | `double_claim_fails`, `claim_datum_not_updated_fails` |
| Claim skips the protocol fee | An output to the fee address must hold `>= fee` of the pot's unit | `fee_missing_fails`, `claim_native_token_fee_in_ada_fails` |
| Claim pays a short fee | Fee is `floor(amount × bps / 10000)`, checked against what the fee address receives | `fee_short_fails`, `prop_fee_rounds_down_by_less_than_one` |
| Claims split into dust to dodge the fee (or, with rounding up, to burn the pot's funds on fees) | Fee rounds down; a claim must owe at least one whole fee unit unless it settles everything earned | `claim_too_small_to_owe_a_fee_fails`, `final_dust_claim_settles_without_fee` |
| Fee sent to the wrong address (or the right key with another stake key) | Fee output must match the settings `fee_address` exactly | `fee_to_wrong_address_fails`, `fee_to_fee_key_with_other_stake_fails` |
| Forged or missing fee settings (e.g. 0% fee) | Settings read only from a reference input holding the NFT of the `settings_policy` **parameter** | `claim_fake_fee_settings_fails`, `claim_fee_settings_missing_fails` |
| Protocol raises the fee to confiscate payroll | `fee_bps <= 500` enforced on settings write and again on read | `fee_settings_reject_over_cap`, `claim_fee_settings_over_cap_fails` |
| Protocol changes the fee with no notice | Fee settings refuse any `apply_delay` under one day | `fee_settings_with_short_delay_fails`, `fee_change_proposal_with_a_day_notice` |
| Protocol closes the fee settings, freezing every claim and so every pot's earned pay | PayDay's settings validator never allows `Close` (the library rule alone would) | `fee_settings_cannot_be_closed_fails`, `library_settings_close_would_pass` |
| Payee list changed without team quorum | Add/cancel/remove/withdraw/team change need N-of-M (`checks.members_signed`) | `add_payee_without_quorum_fails`, `cancel_without_quorum_fails`, `remove_payee_without_quorum_fails`, `withdraw_without_quorum_fails` |
| Datum tampering inside an allowed action | Continuation datum must equal the exact expected datum | `claim_raises_own_salary_fails`, `claim_replaces_team_fails`, `add_payee_and_edit_another_fails`, `top_up_that_edits_payroll_fails`, `withdraw_and_rewrite_payroll_fails` |
| Claim takes more than amount + fee out of the pot | Pot may lose at most `amount + fee` of its unit and nothing else | `claim_takes_extra_from_pot_fails` |
| Claim pays someone other than the payee | `>= amount` must reach the payee's exact address | `claim_pays_someone_else_fails`, `claim_pays_payee_short_fails` |
| Draining the treasury through a cancelled or removed payee | Pay stops at `end`; a removed payee has no entry, and a reused index belongs to someone else's key | `cancelled_payee_claims_past_end_fails`, `removed_payee_cannot_claim_fails`, `claim_out_of_range_index_fails` |
| Cancel that skips earned pay (backdated end) | `end >= upper validity bound`, so the end is never before the moment the tx lands | `cancel_backdated_skips_earned_pay_fails`, `cancel_without_upper_bound_fails` |
| Team withdraws pay already earned | Withdraw must leave every payee's owed pay at the upper bound, plus its fee at the 5% cap, plus 20 ADA in ADA pots for the pot's own min-UTxO | `withdraw_below_owed_pay_fails`, `withdraw_leaving_owed_without_fee_reserve_fails` |
| Team removes or closes over unpaid earnings | Remove needs `end <= now` and nothing owed; close needs `Σ owed == 0` | `remove_payee_with_unpaid_earnings_fails`, `remove_payee_before_end_fails`, `close_with_owed_pay_fails` |
| Team adds a payee (backdated, or with a 1 ms period and a huge salary) who then takes pay others already earned | New payees start at or after the upper bound, and **seniority**: a claim must leave in the pot what every earlier payee is owed (with capped fee) at the upper bound | `add_payee_backdated_fails`, `sock_puppet_drains_earned_pay_fails`, `new_payee_claims_above_senior_reserve` |
| Earned pay stuck forever because a payee can't claim (lost key, broken script) | A team quorum can push that payee's earned pay to the payee's own address, after which the pot can be settled and closed | `team_pushes_pay_to_payee` |
| Team takes everything by dropping the NFT | Every non-close action needs one continuation with the NFT; close needs the burn and quorum | `withdraw_everything_by_dropping_nft_fails`, `close_without_burning_nft_fails` |
| Double satisfaction across two pots | Exactly one input at the PayDay script per transaction | `claim_from_two_pots_at_once_fails` |
| Spending a fake pot (no NFT) at the script address | The spent UTxO must hold exactly one token of the PayDay policy | `spend_utxo_without_pot_nft_fails` |
| Forged pot NFT or second NFT | One-shot mint: seed spent, name derived from the seed, quantity 1 | `create_without_seed_fails`, `create_two_nfts_fails`, `create_wrong_nft_name_fails` |
| Pot created already "claimed" or otherwise malformed | Create requires fresh payees and valid unit; add requires fresh payee | `create_with_preclaimed_payee_fails`, `add_payee_with_preclaimed_balance_fails`, `add_payee_zero_period_fails`, `create_paying_in_pot_nfts_fails` |
| Pot locked forever by an unreachable threshold | Threshold must be reachable and the team must sign at create and on every team change | `create_with_unreachable_threshold_fails`, `update_team_unreachable_threshold_fails`, `update_team_new_team_not_signing_fails` |
| Hostile team change | Old **and** new N-of-M must sign | `update_team_without_old_quorum_fails` |
| Token spam bloats the pot past ledger limits | Pot may hold only ADA, its unit and its NFT | `claim_spams_junk_token_into_pot_fails` |
| Payee or member list grows until the pot can't be spent | At most 30 payees and 20 team members; a claim on a full pot uses ~16% of the tx memory budget | `add_payee_over_cap_fails`, `claim_last_payee_of_full_pot`, `create_with_too_many_members_fails` |
| Pot redirected to an attacker's stake key (whoever builds a claim, top-up or any other spend collects the pot's staking rewards) | Every spend that keeps the pot alive goes through `expect_continuation`, which requires `cont.address == own_output.address` (`payday.ak`): payment and stake credential both. Close leaves no pot. | `claim_moves_pot_stake_credential_fails`, and for each of claim, top-up, withdraw, cancel, remove, add payee and team change: `*_hijacks_pot_stake_fails`, `*_swaps_pot_stake_fails`, `*_strips_pot_stake_fails`, with `staked_pot_*_keeps_stake` showing a staked pot still works |
| Outsiders tie up the pot with empty top-ups | Top-up needs a team member's signature and must add pay units | `top_up_by_outsider_fails`, `top_up_of_nothing_fails` |
| Payee set to the pot itself | Payee addresses may not be the PayDay script | `add_payee_paying_into_pot_fails` |

## Known limits (accepted)

- **Solvency is not guaranteed.** The pot only pays what it holds. Earned pay
  is reserved against withdrawals and against newer payees, but if the team
  never funds the pot, payees can't be paid. When a pot is short, earlier
  payees in the list are paid first (seniority).
- **Future pay is the team's promise, not the contract's.** A quorum can cancel
  a payee (pay stops from now on), withdraw anything not yet earned, or add a
  payee whose future pay competes with others' future pay. The app should
  alert payees when the payroll changes (not built yet).
- **The contract doesn't say where withdrawn money goes.** It checks who signs
  and what must stay, not the destination. The app only ever sends it to the
  wallet that signs, and checks the finished transaction before the wallet is
  asked (`strayOutput` in `frontend/src/lib/takeOut.ts`). Someone using the
  library or their own code can send it anywhere.
- **Pushed pay goes where the payee said.** A team push pays the payee's
  address exactly. If that address is a script that needs a particular datum,
  or a key the payee has lost, the money still leaves the pot and counts as
  paid. Untagged payee outputs could in theory also satisfy another protocol's
  payment to the same address in a shared transaction.
- **Deploy-time trust.** Pots trust the fee settings named by the `payday`
  parameters. The fee settings' `propose_auth` and `apply_auth` can set any fee
  up to 5% with a day's notice.
- **A script payee is only as safe as its script.** For a script credential,
  the claim checks that the script ran (withdraw-0), not what it checked
  (library caution on `authorization.is_authorized`).
- **One pot, one UTxO.** Claims and team actions on the same pot are
  serialized (one per block). A payee can make many tiny claims to contend for
  the UTxO; each one pays a tx fee and at least one unit of protocol fee.
- **Funds sent to the script address without a pot NFT are lost.** They match
  no pot and no rule can spend them.
- **People listed earlier are paid first, from pay they earn later too.**
  Seniority protects a member from people added *after* them. It doesn't
  protect a member's already-earned pay from pay that someone listed
  *earlier* earns later: when the balance runs short, an earlier-listed payee
  can collect first, including pay they earned after the later member's.
  Approvers choose the list order at setup, so they could list a payee they
  control ahead of a member with a future start and a very high rate, and it
  would empty the pot after its start with no Withdraw. Withdraw itself always
  leaves all earned pay. The app's My pay tells each member how many people
  are paid ahead of them on each payroll. Not built yet: pay by when the
  pay was earned rather than by list position, or cap a new payee's rate
  against the balance.
- **The fee settings don't check the fee address's shape.** The settings
  contract checks the fee rate, not that `fee_address` is an address an output
  can reach (28-byte credential hashes, no pointer). An unreachable one, once
  applied after its day's notice, would make every claim that owes a fee fail
  in every pot until the settings key proposes a fix and waits out the notice
  again. Today every settings datum this repo writes is checked first
  (`deploy/src/feeAddress.ts`, copied in `off-chain/src/payday/feeAddress.ts`;
  tests in `deploy/test/plan.test.ts` and `off-chain/src/payday/feeAddress.test.ts`),
  and one key holds both propose and apply. Contract fix, not made
  yet (it changes the settings script, so it means a redeploy): check
  the address in `fee_settings_valid` (`payday_settings.ak`): payment hash 28
  bytes, inline stake hash 28 bytes, no pointer.
- **Validators are unaudited**, and so is ContractsLibrary v0.2.0, which the
  library itself labels a preview.
