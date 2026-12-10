import { hasBundledBlueprint } from "./blueprint.js";
import { connect, loadEnv, networkLine, parseTarget, readLaunchRecord, resolveNetwork, waitForTx, walletFromEnv, type ChainProvider, type PaydayEnv, type Target } from "./node.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { mintTestDollar, PaydayContract } from "./payday/contract.js";
import type { LaunchRecord } from "./payday/scripts.js";
import { TxBuilder } from "@meshsdk/core";

// Payday operator commands. Reads ../.env (connection) and .env.local / .env
// (MNEMONIC or PAYDAY_DEPLOY_SKEY: the signing wallet). Prints public facts
// only, never keys. Runs on preprod; add --network devnet for a local devnet.
// Every command first prints one line naming where it goes, e.g.
// "network: preprod via Blockfrost".
//
//   npm start                              status
//   npx tsx src/cli.ts mint-pdusd <whole dollars> [toAddress]
//   npx tsx src/cli.ts pots                 list pots
//
// Launching Payday is the deploy component's job (just deploy-preprod); these
// commands read the launch record it writes to ../deployments/<network>.json.

let target: Target = "preprod";

function requireEnv(): PaydayEnv {
  const env = loadEnv(target);
  if (!env.ok && env.conflict) throw new Error(env.conflict);
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See ../.env.example.`);
  console.log(networkLine(env.env));
  if (!hasBundledBlueprint()) throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  return env.env;
}

async function wire() {
  const env = requireEnv();
  const provider = await connect(env);
  const wallet = await walletFromEnv(env, provider);
  const network = await resolveNetwork(env, provider);
  return { env, provider, wallet, network, name: env.target };
}

async function confirm(built: { txHash: string; awaitInclusion: (o?: { timeoutMs?: number }) => Promise<unknown> }, provider: ChainProvider) {
  console.log(`  submitted ${built.txHash}; waiting for it to land…`);
  await waitForTx(built, provider);
}

/** Where the test dollar is recorded, next to the deploy component's launch record. */
const pdusdPath = (name: string) => resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "deployments", `${name}.pdusd.json`);

async function mintPdusd(dollars: string, to?: string) {
  const { provider, wallet, network, name } = await wire();
  const builder = new TxBuilder({ network, provider });
  const res = await mintTestDollar(builder, wallet, BigInt(dollars) * 1_000_000n, to);
  await res.built.sign();
  await res.built.submit();
  await confirm(res.built, provider);
  const p = pdusdPath(name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ label: "pdUSD (Payday test dollar)", unit: res.unit, policyId: res.policyId, assetNameHex: res.name, issuerKeyHash: res.issuerKeyHash, mintTx: res.built.txHash }, null, 2) + "\n");
  console.log(`Minted ${dollars} pdUSD (Payday test dollar) in ${res.built.txHash}.`);
  console.log(`Unit: ${res.unit}  (put it in ../.env as USDCX_UNIT; also saved to deployments/${name}.pdusd.json)`);
}

async function pots() {
  const { env, provider, wallet, network, name } = await wire();
  const record = readLaunchRecord(name);
  if (!record) throw new Error(`Payday isn't launched on ${name}: no deployments/${name}.json (the deploy component writes it).`);
  const c = new PaydayContract({ provider, network, networkId: env.networkId, wallet, record });
  for (const p of await c.pots())
    console.log(`${p.id}  team ${p.datum.team.threshold}-of-${p.datum.team.members.length}  payees ${p.datum.payees.length}  balance ${p.balance}`);
}

function printRecord(r: LaunchRecord) {
  console.log(`Settings policy id:  ${r.settings.policyId}`);
  console.log(`Settings address:    ${r.settings.address}`);
  console.log(`Payday script hash:  ${r.pot.scriptHash}  (pot NFT policy id)`);
  console.log(`Payday address:      ${r.pot.address}`);
  console.log(`Reference script:    ${r.pot.referenceScriptUtxo}`);
  console.log(`Protocol fee:        ${r.fee.bps} bps, to ${r.fee.address}`);
}

async function status() {
  const env = loadEnv(target);
  if (!env.ok && env.conflict) throw new Error(env.conflict);
  if (!env.ok) {
    console.log(`network: ${target} (not reachable yet)`);
    console.log(hasBundledBlueprint() ? "Blueprint bundled." : "No blueprint bundled: just -f ../on-chain/Justfile build");
    console.log("To submit transactions, set (see ../.env.example):");
    for (const k of env.missing) console.log(`  - ${k}`);
    return;
  }
  console.log(networkLine(env.env));
  console.log(hasBundledBlueprint() ? "Blueprint bundled." : "No blueprint bundled: just -f ../on-chain/Justfile build");
  const name = env.env.target;
  const record = readLaunchRecord(name);
  const state = !record ? "not launched (the deploy component launches it)" : record.status === "pending" ? "launching" : "launched";
  console.log(`Payday on ${name}: ${state}. Record: deployments/${name}.json`);
  if (record) printRecord(record);
}

async function main() {
  const parsed = parseTarget(process.argv.slice(2));
  target = parsed.target;
  const [cmd, ...args] = parsed.rest;
  const run: Record<string, () => Promise<void>> = {
    "mint-pdusd": () => mintPdusd(args[0] ?? "100000", args[1]),
    pots,
  };
  if (cmd === "deploy") throw new Error("Payday is launched by the deploy component: just deploy-preprod (from the project root).");
  if (cmd && !run[cmd]) throw new Error(`Unknown command ${cmd}. Commands: mint-pdusd, pots (none: status).`);
  await (cmd ? run[cmd] : status)();
}

main().catch((e) => {
  console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
