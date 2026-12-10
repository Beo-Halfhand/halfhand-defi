# On-chain (Aiken)

Validators for Payday, team treasury and payroll. Behavior is specified in
[`../spec/payday.md`](../spec/payday.md); threats and the checks that stop them
are in [`../SECURITY.md`](../SECURITY.md).

```
validators/payday.ak            pot: mint (create / burn NFT) + spend (8 actions)
validators/payday_settings.ak   protocol fee settings (ContractsLibrary settings)
validators/payday.test.ak       validator tests, incl. attacks and properties
lib/payroll/types.ak            datum and redeemer types
lib/payroll/rules.ak            accrual, fee, value and datum rules (+ unit tests)
validators/giftcard.ak          cardano-init example, kept until off-chain moves
```

```bash
aiken check     # all tests
aiken build     # writes plutus.json (copied to ../blueprint by `just build`)
```

## Prior work

- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  (`input-output-hk/contracts-library-aiken` v0.2.0, Apache-2.0):
  - **Settings**: `settings/reference` runs the fee settings validator;
    `settings/utils.get_settings_datum` reads the fee.
  - **Smart wallet**: `WalletConfig` and `checks.members_signed` for the
    N-of-M team.
  - **Authorization**: `authorization.is_authorized` for payee claims.
  - **Linear vesting**: time and continuation conventions (see spec §8).
- [cardano-init](https://github.com/input-output-hk/cardano-init): project
  scaffold and the gift-card example.
- [Aiken stdlib](https://github.com/aiken-lang/stdlib) v4.0.0 and
  [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz) v3.0.0.
