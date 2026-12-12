# Payday

Team treasury and payroll on Cardano. A team keeps its payroll money in one
place on chain, lists who gets paid how much and how often, and each person
collects what they have earned whenever they like. The chain does the sums,
so nobody has to trust a spreadsheet or wait for someone to press "send".

Built for the Cardano DevX hackathon. Runs on the **preprod** test network.

## Team

Beo Halfhand (solo).

## How it works

1. A team (say 2 of 3 founders) opens a payroll pot and funds it with ADA or
   a stablecoin.
2. They add people: "Alice gets 1,000 a month, starting on the 1st." Changes
   to the payroll need the agreed number of team signatures. People listed
   when the payroll is set up can start up to 90 days back, so pay they have
   already earned is ready at once. People added later start from that day,
   so nobody can cut ahead of pay already owed.
   The contract and the off-chain library handle any number of approvers
   (`sign({ signers })`); the app signs with one wallet, so in the app a
   payroll has one approver for now.
3. Alice opens the app and collects what she has earned so far. The contract
   works out the amount: whole pay periods since her start date, times her
   pay, minus what she has already taken. She can't take more.
4. If the team stops Alice's pay, it stops from that moment on. She keeps
   the completed pay periods before it (a period that isn't finished isn't
   paid), and nobody can backdate the stop.
5. Approvers can't withdraw pay a member has already earned: every withdrawal
   has to leave all earned, uncollected pay in the payroll (plus room for
   PayDay's highest possible fee), and stopping someone's pay never cancels
   pay periods they've already completed. If a pot runs short, people are
   paid in the order they were added; My pay shows each member how many
   people are paid ahead of them.
6. Each payout pays Payday a small fee, set to 0.5%. The contract won't let a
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

Demo on preprod pays in pdUSD, a test token we mint; mainnet pays in USDCx.
pdUSD is a preprod test dollar with 6 decimals, like USDC. Explorers without
token registry data show it in raw units: 1,000,000,000 is $1,000.

The full rules are in [`spec/payday.md`](spec/payday.md). What each check
protects against, and the test that proves it, is in
[`SECURITY.md`](SECURITY.md).

## Kickoff requirements: where they live

| Requirement | Where it is |
|---|---|
| New public repo; first commit is cardano-init's output | Commit `8bb8fe2` "chore: scaffold project with cardano-init" (Aiken, MeshJS, Yaci DevKit), untouched |
| Uses ContractsLibrary | `on-chain/aiken.toml:19-20` (`input-output-hk/contracts-library-aiken` v0.2.0). Settings: `on-chain/validators/payday_settings.ak:14` (`settings/reference`), used at `:38` (`reference_spend`) and `:53` (`reference_mint`). Authorization: `on-chain/validators/payday.ak:21`, used at `:117` (`is_authorized`). Fee read: `payday.ak:22` (`settings/utils`), used at `:329` (`get_settings_datum`). Team approvals: `on-chain/lib/payroll/rules.ak:11-12` (`smart_wallet` checks and `WalletConfig`), used at `:136` (`members_signed`). See [Prior work](#prior-work) |
| Our own validators | `on-chain/validators/payday.ak` (the payroll pot and its NFT policy), `on-chain/validators/payday_settings.ak` (fee settings); rules in `on-chain/lib/payroll/` |
| Tests for our validators | `on-chain/validators/payday.test.ak` (138 tests, attack by attack in [`SECURITY.md`](SECURITY.md)) and `on-chain/lib/payroll/rules.ak` (10 more) |
| `just build` and `just test` pass, devnet end to end included | Root `Justfile`. On the devnet: `off-chain/src/payday/payday.devnet.test.ts`, `deploy/test/devnet.e2e.test.ts`, and the app driven in headless Chromium (`frontend/e2e/bot-walkthrough.e2e.ts`, `bot-chaos.e2e.ts`), run by `devnet/scripts/devnet-test.sh` |
| Validators on preprod; script addresses and policy IDs in the README | [Preprod addresses](#preprod-addresses) below; the same facts in `deployments/preprod.json` |
| README lists the team and an overview | [Team](#team) and [How it works](#how-it-works) above |
| Frontend on preprod with one command | `just frontend` (http://localhost:5173). No provider key yet? `http://localhost:5173/?demo` shows every screen with made-up example data and sends nothing |
| `.env.example` that takes a preprod provider key | `.env.example`; a free preprod key from [Demeter](https://demeter.run) (`DEMETER_API_KEY`) or [Blockfrost](https://blockfrost.io) (`BLOCKFROST_PROJECT_ID`), see [Settings (.env)](#settings-env) |

## How it makes money

Payday takes a protocol fee on every payout, a percentage of the amount paid
(0.5% to start). The contract enforces it: a claim that doesn't pay the fee
to Payday's fee address is rejected on chain. The fee can never go above 5%,
because that cap is written into the contract, and any change to the rate
takes effect only after at least a day's notice to teams.

The fee comes out of the payroll, on top of the pay: the person paid gets the
full amount. Their wallet builds the claim, so it pays the network fee and the
small amount of ADA every Cardano payment must carry, including the one with
the fee (about 1 ADA on a dollar payroll; on an ADA payroll, only what a small
fee lacks of that minimum). That ADA goes to Payday's fee address with the
fee, and the claim screen shows the exact amount before anyone claims.

The first customers are teams and DAOs that pay contributors from a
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
nothing sent. For the real app on preprod, put a free preprod key from
Demeter or Blockfrost in `.env` (see [Settings](#settings-env)).

`just test` runs the whole flow on a throwaway Yaci devnet: deploy the fee
settings, open a pot, top it up, pay someone with the fee taken, refuse a
claim for more than was earned, and withdraw only what nobody is owed. If a devnet is already
running, it uses that one and leaves it running. Without Yaci DevKit
installed, the devnet part is skipped and the rest still runs. The app's
tests build it and load the built page in headless Chromium (Playwright
downloads it the first time); they fail on any console error or a blank page.
One of them claims pay against a small fake ledger (recorded preprod
settings and Payday's real script) and checks the app says "Confirming on
chain…" until the claim is recorded, then shows the new state everywhere.

The app's server listens on 127.0.0.1 only. To use it from another of your
own machines, build and serve it (`just -f frontend/Justfile serve`, port
4173) and put a private HTTPS proxy in front, for example
`tailscale serve --bg --https=8443 4173`. Set `PAYDAY_APP_HOST` to the name
that proxy answers on (such as `your-machine.your-tailnet.ts.net`); the
server refuses requests for any other host name.

## Settings (.env)

Copy `.env.example` to `.env`, which git ignores. Every part of the project
reads the same file.

| Name | What it is for |
|---|---|
| `CARDANO_NETWORK` | Always `preprod` for this project. |
| `DEMETER_API_KEY` | Chain access for preprod through [Demeter](https://demeter.run). |
| `BLOCKFROST_PROJECT_ID` | Alternative chain access through [Blockfrost](https://blockfrost.io), used when there is no Demeter key. |
| `PAYDAY_FAUCET` | Optional, preprod demo only: `on` shows "Get 1,000 test dollars" in the app. The app's server mints pdUSD from the `PAYDAY_DEPLOY_SKEY` key (the token's issuer) to the wallet that asks, once per wallet per UTC day. Off when blank. |
| `PAYDAY_FAUCET_DAILY_MAX` | Optional: the most faucet mints a day in all (default 50). Each mint also sends about 1 ADA (the ledger minimum) from the deploy wallet with the tokens. |
| `PAYDAY_PROVIDER` | Optional: `demeter` or `blockfrost` to use that provider only, even when both keys are set. Blank: Demeter wins. |
| `INDEXER_URL`, `INDEXER_PORT`, `YACI_ADMIN_URL` | Written by `just -f devnet/Justfile dev` when a local devnet is running. Leave them blank or commented out otherwise. A devnet is only used when asked for by name (`--network devnet`, `network=devnet`, `just -f off-chain/Justfile test-devnet`); while `INDEXER_URL` is set, preprod commands stop and say so. |
| `PAYDAY_DEPLOY_SKEY` | Absolute path (or one starting with `~/`) to the deployer's cardano-cli payment signing key file, for the deploy and for off-chain commands such as `mint-pdusd`. Keep the key outside this folder; the key itself never goes in `.env`. |
| `MNEMONIC` | Off-chain only, optional: a seed phrase to sign with instead of `PAYDAY_DEPLOY_SKEY`. Leave it blank to use the key file. |
| `PAYDAY_DEPLOY_ADDRESS` | Deploy only, optional: the deployer's address, if its funds sit at an address with a stake part. Also lets the dry run price the real transaction without the key. |
| `PAYDAY_FEE_BPS` | Deploy only, optional: the starting fee in basis points (default 50, which is 0.5%; at most 500). |
| `PAYDAY_FEE_ADDRESS` | Deploy only, optional: where fees go (default: the deployer's address). A base or enterprise `addr_test1…` address; anything a payment can't reach (a pointer or reward address, a wrong-length key hash) is refused before anything is built. |
| `PAYDAY_FEE_DELAY_MS` | Deploy only, optional: notice before a fee change applies (default and minimum: one day). |

Built and tested on Demeter (preferred); any Blockfrost-compatible key works.

The deploy, the off-chain commands and the app choose chain access the same
way: Demeter when `DEMETER_API_KEY` is set, else Blockfrost when
`BLOCKFROST_PROJECT_ID` is set, unless `PAYDAY_PROVIDER` names one. Each
off-chain command first prints one line naming it, such as
`network: preprod via Blockfrost`, and the app's server prints
`chain: preprod via Blockfrost` when it starts; never a key.

Never commit `.env` or a signing key.

## Deploying to preprod

One transaction launches Payday. It mints the fee settings token, locks it
at the settings contract with the starting fee, and stores the pot contract
as a reference script at an address nobody can spend from.

```bash
just deploy-preprod-dry-run   # shows exactly what it would do; signs and sends nothing
just deploy-preprod           # signs with PAYDAY_DEPLOY_SKEY and sends
```

The deployer needs about 35 test ADA: about 31 ADA stays locked with the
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

## Layout

```
on-chain/      Aiken contracts: the payroll pot and the fee settings (writes blueprint/plutus.json)
off-chain/     MeshJS transaction building for the app
frontend/      The web app (Vite + React + MeshJS), preprod only
deploy/        Preprod launch script and the devnet end-to-end test
devnet/        Local Yaci DevKit devnet for tests
spec/          What the contracts do, in plain Markdown
blueprint/     Contract blueprint, generated by the on-chain build
deployments/   Addresses written by the deploy script
SECURITY.md    Threats, the checks that stop them, and the tests that prove it
```

## Prior work

Payday builds on these projects. The payroll logic (accrual, claims,
reserves, seniority, the fee rule) is new; the pieces below are reused.

- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  from IOG, through its Aiken package
  [`input-output-hk/contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken)
  v0.2.0 (Apache-2.0):
  - Settings: the fee settings contract is the library's settings
    validator (`settings/reference`), with Payday's fee cap, minimum notice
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
