# Security

Threats to the Payday validators (`on-chain/validators/payday.ak`,
`on-chain/validators/payday_settings.ak`), one line each: the threat, the check
that blocks it, and the test in `on-chain/validators/payday.test.ak` that shows
the attack failing. Full rules: [`spec/payday.md`](spec/payday.md).

## Threats and checks

| Threat | Blocked by | Test |
|---|---|---|
| Someone other than the payee claims their pay | Claim requires the payee's payment credential (`authorization.is_authorized`) | `claim_wrong_signer_fails`, `claim_signed_by_team_not_payee_fails` |
| Claim before the start date | `earned` is 0 until a whole period has passed since `start` | `claim_before_start_fails`, `claim_inside_first_period_fails` |
| Claim more than earned | `claimed + amount <= earned(now)` | `claim_more_than_earned_fails`, `prop_claim_accepted_iff_earned` |
| Claim with a time in the future | `now` is the validity range's finite lower bound, which the ledger keeps at or before real time | `claim_without_lower_bound_fails` |
| Double claim of the same pay | The continuation datum must record `claimed += amount` exactly | `double_claim_fails`, `claim_datum_not_updated_fails` |
| Claim skips the protocol fee | An output to the fee address must hold `>= fee` of the pot's unit | `fee_missing_fails`, `claim_native_token_fee_in_ada_fails` |
| Claim pays a short fee | Fee is `ceil(amount × bps / 10000)`, checked against what the fee address receives | `fee_short_fails`, `prop_fee_rounds_up_by_less_than_one` |
| Fee sent to the wrong address (or the right key with another stake key) | Fee output must match the settings `fee_address` exactly | `fee_to_wrong_address_fails`, `fee_to_fee_key_with_other_stake_fails` |
| Forged or missing fee settings (e.g. 0% fee) | Settings read only from a reference input holding the NFT of the `settings_policy` **parameter** | `claim_fake_fee_settings_fails`, `claim_fee_settings_missing_fails` |
| Protocol raises the fee to confiscate payroll | `fee_bps <= 500` enforced on settings write and again on read; changes wait out the settings delay | `fee_settings_reject_over_cap`, `claim_fee_settings_over_cap_fails` |
| Payee list changed without team quorum | Add/cancel/remove/withdraw/team change need N-of-M (`checks.members_signed`) | `add_payee_without_quorum_fails`, `cancel_without_quorum_fails`, `remove_payee_without_quorum_fails`, `withdraw_without_quorum_fails` |
| Datum tampering inside an allowed action | Continuation datum must equal the exact expected datum | `claim_raises_own_salary_fails`, `claim_replaces_team_fails`, `add_payee_and_edit_another_fails`, `top_up_that_edits_payroll_fails`, `withdraw_and_rewrite_payroll_fails` |
| Claim takes more than amount + fee out of the pot | Pot may lose at most `amount + fee` of its unit and nothing else | `claim_takes_extra_from_pot_fails` |
| Claim pays someone other than the payee | `>= amount` must reach the payee's exact address | `claim_pays_someone_else_fails`, `claim_pays_payee_short_fails` |
| Draining the treasury through a cancelled or removed payee | Pay stops at `end`; a removed payee has no entry, and a reused index belongs to someone else's key | `cancelled_payee_claims_past_end_fails`, `removed_payee_cannot_claim_fails`, `claim_out_of_range_index_fails` |
| Cancel that skips earned pay (backdated end) | `end >= upper validity bound`, so the end is never before the moment the tx lands | `cancel_backdated_skips_earned_pay_fails`, `cancel_without_upper_bound_fails` |
| Team withdraws pay already earned | Withdraw must leave `Σ owed` at the upper bound in the pot | `withdraw_below_owed_pay_fails` |
| Team removes or closes over unpaid earnings | Remove needs `end <= now` and nothing owed; close needs `Σ owed == 0` | `remove_payee_with_unpaid_earnings_fails`, `remove_payee_before_end_fails`, `close_with_owed_pay_fails` |
| Team adds a backdated payee to race others for earned pay | New payees must start at or after the upper bound | `add_payee_backdated_fails` |
| Team takes everything by dropping the NFT | Every non-close action needs one continuation with the NFT; close needs the burn and quorum | `withdraw_everything_by_dropping_nft_fails`, `close_without_burning_nft_fails` |
| Double satisfaction across two pots | Exactly one input at the Payday script per transaction | `claim_from_two_pots_at_once_fails` |
| Spending a fake pot (no NFT) at the script address | The spent UTxO must hold exactly one token of the Payday policy | `spend_utxo_without_pot_nft_fails` |
| Forged pot NFT or second NFT | One-shot mint: seed spent, name derived from the seed, quantity 1 | `create_without_seed_fails`, `create_two_nfts_fails`, `create_wrong_nft_name_fails` |
| Pot created already "claimed" or otherwise malformed | Create requires fresh payees and valid unit; add requires fresh payee | `create_with_preclaimed_payee_fails`, `add_payee_with_preclaimed_balance_fails`, `add_payee_zero_period_fails`, `create_paying_in_pot_nfts_fails` |
| Pot locked forever by an unreachable threshold | Threshold must be reachable and the team must sign at create and on every team change | `create_with_unreachable_threshold_fails`, `update_team_unreachable_threshold_fails`, `update_team_new_team_not_signing_fails` |
| Hostile team change | Old **and** new N-of-M must sign | `update_team_without_old_quorum_fails` |
| Token spam bloats the pot past ledger limits | Pot may hold only ADA, its unit and its NFT | `claim_spams_junk_token_into_pot_fails` |
| Payee list grows until the pot can't be spent | At most 30 payees; a claim on a full pot uses ~10% of the tx memory budget | `add_payee_over_cap_fails`, `claim_last_payee_of_full_pot` |
| Pot redirected to an attacker's stake key | Continuation must keep the same full address | `claim_moves_pot_stake_credential_fails` |
| Outsiders tie up the pot with empty top-ups | Top-up needs a team member's signature and must add pay units | `top_up_by_outsider_fails`, `top_up_of_nothing_fails` |
| Payee set to the pot itself | Payee addresses may not be the Payday script | `add_payee_paying_into_pot_fails` |

## Known limits (accepted)

- **Solvency is not guaranteed.** The pot only pays what it holds. Earned pay is
  reserved against team withdrawals, but if the team never funds the pot,
  payees can't be paid. Claims are first come, first served.
- **A colluding quorum can still redirect future pay.** It can add a
  high-salary payee starting now; that payee's pay accrues only from now, so
  existing payees have at least one full period to claim what they earned.
  The app should alert payees when a payee is added.
- **A script payee is only as safe as its script.** For a script credential,
  the claim checks that the script ran (withdraw-0), not what it checked
  (library caution on `authorization.is_authorized`).
- **One pot, one UTxO.** Claims and team actions on the same pot are
  serialized (one per block). A payee can make many tiny claims to contend for
  the UTxO; each one pays a tx fee and at least one unit of protocol fee.
- **Funds sent to the script address without a pot NFT are lost.** They match
  no pot and no rule can spend them.
- **Validators are unaudited**, and so is ContractsLibrary v0.2.0, which the
  library itself labels a preview.
