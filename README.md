# PayDay

Team treasury and payroll on Cardano. A team keeps its payroll money in one
place on chain, lists who gets paid how much and how often, and each person
collects what they have earned whenever they like. The chain does the sums,
so nobody has to trust a spreadsheet or wait for someone to press "send".

**Try it:** the app is live at
[payday.halfhand.dev](https://payday.halfhand.dev), on Cardano's Preprod, the
step before mainnet. No wallet needed to look around:
[open the example team](https://payday.halfhand.dev/?demo). Its people and
payments are made up, and nothing is sent. The short version, with pictures:
[halfhand.dev/payday](https://halfhand.dev/payday/).

To run or join a payroll you need a Cardano wallet (we tested Lace and 1AM) set
to Preprod, with some tADA in it, free from the Cardano faucet. About 10 is
enough to collect pay or set up a small team, about 25 for a full team of 30.
Of that, 5 is a safety deposit the wallet keeps aside; the rest covers network
costs and the tADA a payroll has to hold.

**Where it stands:**

- It works on Preprod, Cardano's public network for trying things out. It is
  not on mainnet. No outside auditor has checked the contracts, so don't put
  mainnet funds in them.
- PayDay takes 0.5% of each payment, out of the payroll. The person paid gets
  the full amount.
- An approver can take money back out, as long as nobody has earned it yet. In
  the app it goes to the wallet that signs. A last bit stays in: 20 tADA in a
  tADA payroll, about 2 to 16 tADA in a dollar payroll, by team size. In your own
  copy the button is off until you build with `PAYDAY_TAKE_OUT=on`.
- In the app any one approver can do all of this alone: add people, stop their
  pay, and take out money meant for later paydays. The contract can already ask
  for more signatures, from up to 20 approvers; the app's take-out button can't
  yet.
- The other limits we know of are in [`SECURITY.md`](SECURITY.md).

Made by Beo Halfhand, solo. It started as an entry in the Cardano DevX
hackathon (December 2026); the [checklist from it](#hackathon-checklist) is
near the end.

## How it works

1. A team (say 2 of 3 founders) opens a payroll pot and funds it with ADA or
   a stablecoin.
2. They add people: "Alice gets 1,000 every 30 days, starting on the 1st." Changes
   to the payroll need the agreed number of team signatures. In the app,
   people listed when the payroll is set up can start up to 90 days back, so pay they have
   already earned is ready at once. People added later start from that day,
   so nobody can cut ahead of pay already owed.
   The contract and the off-chain library handle a team of up to 20
   approvers, any agreed number of whom must sign (`sign({ signers })`); the
   app signs with one wallet, so there any one approver can act alone for now.
3. Alice opens the app and collects what she has earned so far. The contract
   works out the amount: whole pay periods since her start date, times her
   pay, minus what she has already taken. She can't take more.
4. If the team stops Alice's pay, it stops within about 10 minutes (the
   payment's time window). She keeps the completed pay periods before it (a
   period that isn't finished isn't paid), and nobody can backdate the stop.
5. Approvers can't withdraw pay a member has already earned: every withdrawal
   has to leave all earned, uncollected pay in the payroll (plus room for
   PayDay's highest possible fee), and stopping someone's pay never cancels
   pay periods they've already completed. If a pot runs short, people are
   paid in the order they were added; My pay shows each member how many
   people are paid ahead of them.
6. Each payout pays PayDay a small fee, set to 0.5%. The contract won't let a
   payout through without it. PayDay's fee comes out of the payroll on top of
   the pay, so a member always receives the full amount they collect, and the
   contract caps the fee at 5%.

**Big teams:** up to 30 people per payroll, each on their own pay and
schedule. One lead can run several payrolls (one per group or department),
the Set up form imports a team from a spreadsheet (a .csv file or pasted
rows), and someone on two payrolls collects from each on My pay. Before you
sign, the form lists everyone it will add; a spreadsheet that didn't import
holds the setup until you fix it or clear it, and afterwards the payroll says
how many people the chain shows on it.

**What a payroll pays in, on Preprod:** one of three, picked when you set it up.

- **tUSDM**, Moneta's USDM on Preprod. Get some from
  [Moneta](https://tusdm.moneta.global/).
- **tADA**, Preprod's ADA. Get some from the
  [Cardano faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)
  (choose Preprod).
- **pdUSD**, a dollar we made for the demo. It can't be exchanged for US
  dollars, and the live app doesn't hand it out. In your own copy you can mint
  your own: `just build`, put the keys under [Settings](#settings-env) in
  `.env`, then `just -f off-chain/Justfile mint-pdusd`. It has 6 decimals, like
  USDC, so an explorer may show $1,000 as 1,000,000,000.

On mainnet, USDCx is meant to take pdUSD's place.

The full rules are in [`spec/payday.md`](spec/payday.md). What each check
protects against, and the test that proves it, is in
[`SECURITY.md`](SECURITY.md).

## What the contract won't allow

Each line is a rule the payroll contract enforces, next to the test in
`on-chain/validators/payday.test.ak` that proves it. `just test` runs them
all.

| The contract won't allow | Test that proves it |
|---|---|
| Approvers withdrawing pay a member has already earned. Every withdrawal has to leave all earned, uncollected pay in the payroll | `withdraw_below_owed_pay_fails` |
| A withdrawal that leaves the earned pay but no room for PayDay's highest possible fee | `withdraw_leaving_owed_without_fee_reserve_fails` |
| A stop that cancels pay periods someone has already completed | `cancel_backdated_skips_earned_pay_fails`, and `cancelled_payee_claims_pay_earned_before_end` (the completed periods still pay out after the stop) |
| A member receiving less than the full amount they collect. PayDay's fee comes out of the payroll on top of the pay | `claim_pays_payee_short_fails` |
| A fee above 5% | `fee_settings_reject_over_cap` (the fee settings refuse it) and `claim_fee_settings_over_cap_fails` (a claim refuses it) |

One limit: if a payroll runs short, people are paid in the order they were
added (`senior_payee_claims_from_short_pot`,
`junior_payee_waits_while_pot_is_short_fails`). Someone ahead of you can also
collect pay they earn later before you collect yours. My pay shows each member how
many people are paid ahead of them. More in [`SECURITY.md`](SECURITY.md).

## How it makes money

PayDay takes a protocol fee on every payout, a percentage of the amount paid
(0.5% to start). The contract enforces it: a claim that doesn't pay the fee
to PayDay's fee address is rejected on chain. The fee can never go above 5%,
because that cap is written into the contract, and any change to the rate
takes effect only after at least a day's notice to teams.

The fee comes out of the payroll, on top of the pay: the person paid gets the
full amount. Their wallet builds the claim, so it pays the network fee and the
small amount of tADA every Cardano payment must carry, including the one with
the fee (about 1.2 tADA on a dollar payroll; on a tADA payroll, only what a small
fee lacks of that minimum). That tADA goes to PayDay's fee address with the
fee, and the claim screen shows the exact amount before anyone claims.

It is meant first for teams and DAOs that pay contributors from a
treasury. They already hold their funds on chain and want a payroll their
members can check. After them comes any business that pays contractors in
stablecoins and wants pay to go out on schedule without someone sending each
payment by hand.

## Run it

You need [just](https://just.systems), [Aiken](https://aiken-lang.org)
v1.1.24 (the version `on-chain/aiken.toml` pins; another compiler can build
different script hashes from the ones on preprod), Node.js 20 or later, and, for the devnet tests,
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`).

```bash
just build      # compile the contracts (writes blueprint/plutus.json), then the TypeScript parts
just test       # contract, off-chain, deploy and app tests, then the full flow on a local devnet
just frontend   # the web app on http://localhost:5173 (preprod; needs a provider key in .env)
```

No provider key yet? Run `just frontend` anyway and open
`http://localhost:5173/?demo`: every screen with made-up example data,
nothing sent. For the real app on preprod, put a preprod key from
Demeter in `.env` (see [Settings](#settings-env)).

`just test` runs the whole flow on a throwaway Yaci devnet: deploy the fee
settings, open a pot, top it up, pay someone with the fee taken, refuse a
claim for more than was earned, and withdraw only what nobody is owed. If a devnet is already
running, it uses that one and leaves it running. Without Yaci DevKit
installed, the devnet part is skipped and the rest still runs. The app's
tests build it and load the built page in headless Chromium (Playwright
downloads it the first time); they fail on any console error or a blank page.
One of them claims pay against a small simulated ledger (recorded preprod
settings and PayDay's real script) and checks the app says "Confirming on
chain…" until the claim is recorded, then shows the new state everywhere.

The app's server listens on 127.0.0.1 only. To use it from another of your
own machines, build and serve it (`just -f frontend/Justfile serve`, port
4173) and put a private HTTPS proxy of your choice in front of that port. Set
`PAYDAY_APP_HOST` to the host name the proxy answers on; the server refuses
requests for any other host name.

## Settings (.env)

Copy `.env.example` to `.env`, which git ignores. Every part of the project
reads the same file.

| Name | What it is for |
|---|---|
| `CARDANO_NETWORK` | Always `preprod` for this project. |
| `DEMETER_API_KEY` | Chain access for preprod through [Demeter](https://demeter.run). |
| `BLOCKFROST_PROJECT_ID` | Not used. Blockfrost ends Cardano Preprod on 30 December 2026. If it is the only key set, every part stops and asks for `DEMETER_API_KEY`; it is never a fallback. |
| `PAYDAY_FAUCET` | Optional, preprod demo only: `on` shows "Get 1,000 demo dollars" in the app. The app's server mints pdUSD from the `PAYDAY_DEPLOY_SKEY` key (the token's issuer) to the wallet that asks, once per wallet per UTC day. Off when blank. |
| `PAYDAY_FAUCET_DAILY_MAX` | Optional: the most faucet mints a day in all (default 50). Each mint also sends about 1 ADA (the ledger minimum) from the deploy wallet with the tokens. |
| `PAYDAY_TAKE_OUT` | Optional, for the app: `on` shows "Take money out" on the Payroll screen. Off when blank. |
| `PAYDAY_PROVIDER` | Optional: blank or `demeter`. `blockfrost` is refused (Blockfrost ends Cardano Preprod on 30 December 2026). |
| `INDEXER_URL`, `INDEXER_PORT`, `YACI_ADMIN_URL` | Written by `just -f devnet/Justfile dev` when a local devnet is running. Leave them blank or commented out otherwise. A devnet is only used when asked for by name (`--network devnet`, `network=devnet`, `just -f off-chain/Justfile test-devnet`); while `INDEXER_URL` is set, preprod commands stop and say so. |
| `PAYDAY_DEPLOY_SKEY` | Absolute path (or one starting with `~/`) to the deployer's cardano-cli payment signing key file, for the deploy and for off-chain commands such as `mint-pdusd`. Keep the key outside this folder; the key itself never goes in `.env`. |
| `MNEMONIC` | Off-chain only, optional: a seed phrase to sign with instead of `PAYDAY_DEPLOY_SKEY`. Leave it blank to use the key file. |
| `PAYDAY_DEPLOY_ADDRESS` | Deploy only, optional: the deployer's address, if its funds sit at an address with a stake part. Also lets the dry run price the real transaction without the key. |
| `PAYDAY_FEE_BPS` | Deploy only, optional: the starting fee in basis points (default 50, which is 0.5%; at most 500). |
| `PAYDAY_FEE_ADDRESS` | Deploy only, optional: where fees go (default: the deployer's address). A base or enterprise `addr_test1…` address; anything a payment can't reach (a pointer or reward address, a wrong-length key hash) is refused before anything is built. |
| `PAYDAY_FEE_DELAY_MS` | Deploy only, optional: notice before a fee change applies (default and minimum: one day). |

Built and tested on Demeter, through its Blockfrost-compatible API.

The deploy, the off-chain commands and the app reach preprod the same way:
through Demeter, with `DEMETER_API_KEY`. There is no fallback. Without the
key they stop and name it; a key Demeter refuses stops them with "Demeter
refused DEMETER_API_KEY" (the deploy and off-chain commands) or "The chain
provider refused the API key" (the app). Each off-chain command first prints
one line naming the provider, `network: preprod via Demeter`, and the app's
server prints `chain: preprod via Demeter` when it starts; never a key.

Never commit `.env` or a signing key.

## Deploying to preprod

One transaction launches PayDay. It mints the fee settings token, locks it
at the settings contract with the starting fee, and stores the pot contract
as a reference script at an address nobody can spend from.

```bash
just deploy-preprod-dry-run   # shows exactly what it would do; signs and sends nothing
just deploy-preprod           # signs with PAYDAY_DEPLOY_SKEY and sends
```

The deployer needs about 35 tADA: about 31 of it stays locked with the
settings token and the reference script, plus a fee under 1 ADA. After it
lands, the deploy writes `deployments/preprod.json` (for the app to read) and
fills in the table below. Running it a second time is refused unless you add
`--again`.

### Preprod addresses

<!-- payday-preprod:start -->
| What | Preprod value |
|---|---|
| Pot script hash (also the pot NFT policy ID) | `e95f7088f1a4cae5cdb89f9ad05752ddc58af4211cbe512caa0b8dd5` |
| Pot address (no stake part) | `addr_test1wr547uyg7xjv4ewdhz0e45zh2twutzh5yywtu5fv4g9cm4gwhn0z9` |
| Pot reference script UTxO | `3fdd430949d9efb6fd81fd22dd06fe1d8d4489728c48a3da8c66c2736b3f5117#1` |
| Fee settings policy ID (also its script hash) | `1cf501d91d26424ba4e725cf426ca363425889fd7c499628a41e40e7` |
| Fee settings address | `addr_test1wqw02qwer5nyyjayuuju7snv5d35ykyfl47yn93g5s0ypeckxfv6z` |
| Fee settings NFT name (hex of `payday-fee`) | `7061796461792d666565` |
| Fee settings UTxO | `3fdd430949d9efb6fd81fd22dd06fe1d8d4489728c48a3da8c66c2736b3f5117#0` |
| Launch transaction | `3fdd430949d9efb6fd81fd22dd06fe1d8d4489728c48a3da8c66c2736b3f5117` |
| Protocol fee | 50 bps (0.50%) |
<!-- payday-preprod:end -->

To check that these are the scripts this repo compiles today, run
`just check-preprod`: it builds `on-chain/` and compares the hashes.

## Repo layout

cardano-init made `on-chain/`, `off-chain/`, `devnet/`, `spec/` and
`blueprint/`. We added `frontend/`, `deploy/` and `deployments/`.

```
on-chain/      Aiken contracts: the payroll pot and the fee settings, with their tests
off-chain/     MeshJS code that builds the transactions the app sends
frontend/      The web app (Vite + React + MeshJS), preprod only
deploy/        The preprod launch, the check that preprod matches this repo, and a devnet test of the whole flow
devnet/        A local Yaci DevKit devnet for the tests
spec/          What the contracts do, in plain Markdown
blueprint/     The compiled contracts (plutus.json, written by just build)
deployments/   What the preprod launch and the pdUSD mint recorded
SECURITY.md    Each attack, the check that stops it, and the test that proves it
```

## Prior work

PayDay builds on these projects. The payroll logic (accrual, claims,
reserves, seniority, the fee rule) is new; the pieces below are reused.

- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  from IOG, through its Aiken package
  [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken)
  v0.2.0 (Apache-2.0):
  - Settings: the fee settings contract is the library's settings
    validator (`settings/reference`), with PayDay's fee cap, minimum notice
    and no-close rule on top. Pots read the fee with
    `settings/utils.get_settings_datum`.
  - Smart wallet: `WalletConfig` and `checks.members_signed` give the
    N-of-M team approvals.
  - Authorization: `authorization.is_authorized` decides who may claim a
    payee's pay (a key signature, or a script).
  - Linear vesting: its time and continuation conventions shaped the pot
    (see [`spec/payday.md`](spec/payday.md) §8).
- [cardano-init](https://github.com/input-output-hk/cardano-init): the
  project scaffold (Aiken, MeshJS and Yaci DevKit wired together), its
  devnet test runner, and the provider setup the deploy script follows.
- [MeshJS](https://meshjs.dev) `@meshsdk/core` 2.0.1 for transactions.
- [Yaci DevKit](https://devkit.yaci.xyz) for the local devnet.
- [Aiken stdlib](https://github.com/aiken-lang/stdlib) v4.0.0 and
  [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz) v3.0.0.
- [@noble/hashes](https://github.com/paulmillr/noble-hashes) for the pot
  token name hash off chain.

## Hackathon checklist

What the Cardano DevX hackathon asked for, where this repo meets it, and how to
check it.
Every command runs from the root of a fresh clone. You need the tools listed
in [Run it](#run-it).

| Requirement | Where it is met | How to check it |
|---|---|---|
| `just build` passes on a fresh clone | Root `Justfile`: compiles the contracts in `on-chain/` (writes `blueprint/plutus.json`), then builds `off-chain/` and `deploy/` | `just build` ends with "✓ Build complete" |
| `just test` passes on a fresh clone | Root `Justfile`: contract tests (`on-chain/validators/payday.test.ak`, 138 tests; `on-chain/lib/payroll/rules.ak`, 10 more), off-chain, deploy and app tests, then the whole flow on a local devnet (`devnet/scripts/devnet-test.sh`) | `just test` ends with "✓ All tests passed" |
| `just frontend` starts the app | Root `Justfile` runs the web app in `frontend/` on preprod | `just frontend`, then open http://localhost:5173. With no provider key in `.env`, open http://localhost:5173/?demo instead |
| First commit is cardano-init's output, untouched | Commit `8bb8fe2` "chore: scaffold project with cardano-init" (Aiken, MeshJS, Yaci DevKit) | `git log --reverse --oneline \| head -1` prints `8bb8fe2`; `git show --stat 8bb8fe2` lists only the scaffold's 29 files |
| Uses contracts-library | `on-chain/aiken.toml` line 19 (`input-output-hk/contracts-library-aiken` v0.2.0), imported in `on-chain/validators/payday.ak`, `on-chain/validators/payday_settings.ak` and `on-chain/lib/payroll/`. Which parts and why: [Prior work](#prior-work) | `grep -rn "use contracts_library" on-chain/validators on-chain/lib` |
| Our own validators, with tests | `on-chain/validators/payday.ak` (the payroll pot and its token policy) and `on-chain/validators/payday_settings.ak` (fee settings); rules in `on-chain/lib/payroll/`. Each attack and the test that stops it: [`SECURITY.md`](SECURITY.md) | `just -f on-chain/Justfile test` |
| Validators on preprod, with script addresses and policy IDs | [Preprod addresses](#preprod-addresses) above; the same values in `deployments/preprod.json` | Look up the launch transaction `3fdd4309…5117` on any preprod explorer |
| What runs on preprod is this repo's latest compiled code | `deploy/test/preprod-record.test.ts` compiles both validators from `on-chain/`, applies the same settings the launch used, and compares the resulting hashes and addresses with `deployments/preprod.json` and the table above. It fails if any contract code changes without a new deploy | `just check-preprod` (also part of `just test`). On a preprod explorer, output #1 of the launch transaction holds a reference script with hash `e95f7088…8dd5`, the pot script hash in the table |
| Frontend reads a preprod provider key from `.env` | `.env.example`: a preprod key from [Demeter](https://demeter.run) (`DEMETER_API_KEY`). Blockfrost ends Cardano Preprod on 30 December 2026, so a Blockfrost key is not used. See [Settings (.env)](#settings-env) | `cp .env.example .env`, add a key, run `just frontend`. The server's first line names the provider, never the key |
| Demo data only | The app's example mode shows an invented team, Northwind Studio, with invented people and addresses (`frontend/src/lib/payday.ts`, "example data"). Tests use invented names and throwaway wallets. The app runs on Preprod only and pays in tADA, tUSDM or pdUSD; it refuses a wallet or an address on mainnet | Open http://localhost:5173/?demo: a yellow line says "Example data. These people and payments aren't real." Every example address in `frontend/src/lib/payday.ts` contains `example0only` |
| README lists the team and an overview | The [top of this page](#payday) and [How it works](#how-it-works) | Read them |

## License

Apache-2.0: see [LICENSE](LICENSE). PayDay started from IOG's cardano-init scaffold (also Apache-2.0); [NOTICE](NOTICE) lists the files that came from it.
