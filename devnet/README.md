# Devnet — Yaci DevKit

[Yaci DevKit](https://devkit.yaci.xyz) runs a private Cardano **devnet** on your
machine: a local node plus the **Yaci Store** indexer, which exposes a
**Blockfrost-compatible API** (`http://localhost:8080/api/v1/`). You deploy and
exercise your contracts against it end-to-end — no public testnet, no real
funds. A built-in faucet tops up test wallets on demand.

It is a development/testing tool, never deployed, which is why it fills the
**devnet** role rather than infrastructure.

## Tasks

| Command | What it does |
|---|---|
| `just test` | **Self-contained.** Spins up a throwaway devnet, runs the integration test, the off-chain suite and the Payday end-to-end test (`deploy/test/devnet.e2e.test.ts`) against it, then tears it down. If a devnet is already running (a `just dev` somewhere), it uses that one and leaves it running, because starting `yaci-devkit` again would kill it. If `yaci-devkit` isn't installed, it skips and passes (so CI without it stays green). |
| `just dev` | Start a **persistent** devnet (for iterating on transactions with the off-chain `create`/`redeem`) and write its connection details into `../.env`. Long-running — Ctrl-C to stop. |
| `just clean` | Stop the devnet and clear the connection details from `../.env`. |
| `just build` | No-op (a devnet has nothing to build). |

`just test` drives the devnet lifecycle in `scripts/devnet-test.sh` (start →
wait until the chain is advancing and the faucet can fund an address → run
`integration.test.mjs` → always tear down). `just dev` is only for interactive
work where you want a devnet to stay up.

## How off-chain connects to it

`just dev` writes the standard connection keys into the shared `../.env`:

```
INDEXER_URL=http://localhost:8080/api/v1/
INDEXER_PORT=8080
YACI_ADMIN_URL=http://localhost:10000
```

Off-chain components use this devnet only when asked for it by name
(`--network devnet`, `network=devnet`, `just -f off-chain/Justfile test-devnet`);
then its address is `INDEXER_URL` when set, else Yaci DevKit's own. Setting
`INDEXER_URL` alone never switches them to the devnet: while it is set,
preprod commands stop and say so, so a devnet left running can't be mixed up
with preprod. Leave these keys blank or commented out when no devnet runs.

## Installing Yaci DevKit

`just dev` uses the npm-distributed CLI:

```bash
npm install -g @bloxbean/yaci-devkit
```

Prefer the Docker distribution? Download it and replace the last line of the
`dev` recipe with the devkit directory's `./bin/devkit.sh start`. See the
[DevKit docs](https://devkit.yaci.xyz/introduction) for both paths.

## Funding test wallets

Inside the running devnet shell you can top up any address:

```
devnet:default> topup addr_test1... 1000
```

or fund programmatically from off-chain via the admin API at `YACI_ADMIN_URL`
(MeshJS: `await provider.addressTopup(address, lovelace)`).

## Extending the test

`integration.test.mjs` is dependency-free (Node's built-in `fetch`). It checks
that the devnet serves protocol parameters and that the on-chain blueprint (if
built) loads. Grow it into real deploy/spend round-trips as your protocol takes
shape — add a `package.json` and a richer test runner if you outgrow plain Node.
