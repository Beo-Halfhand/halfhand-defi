import { hasBundledBlueprint } from "./blueprint.js";
import { connect, loadEnv, networkLine, parseTarget, readDeployment, resolveNetwork, waitForTx, walletFromEnv, writeDeployment, type ChainProvider, type PaydayEnv, type Target } from "./node.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { mintTestDollar, PaydayContract } from "./payday/contract.js";
import { resolveScripts, type Deployment } from "./payday/scripts.js";
import { TxBuilder } from "@meshsdk/core";

// Payday operator commands. Reads ../.env (connection) and .env.local / .env
// (MNEMONIC or PAYDAY_DEPLOY_SKEY: the signing wallet). Prints public facts
// only, never keys. Runs on preprod; add --network devnet for a local devnet.
// Every command first prints one line naming where it goes, e.g.
// "network: preprod via Blockfrost".
//
//   npm start                              status
//   npx tsx src/cli.ts deploy <feeBps> <feeAddress>   fee settings + reference script
//   npx tsx src/cli.ts mint-pdusd <whole dollars> [toAddress]
//   npx tsx src/cli.ts pots                 list pots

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

async function deploy(feeBps: string, feeAddress: string) {
  const { env, provider, wallet, network, name } = await wire();
  let dep = readDeployment(name);
  if (!dep?.settings.utxo) {
    const { built, deployment } = await PaydayContract.deploySettings({
      provider, network, wallet, feeBps: Number(feeBps), feeAddress: feeAddress || (await wallet.getChangeAddress()), networkName: name,
    });
    await built.sign();
    await built.submit();
    await confirm(built, provider);
    dep = deployment;
    writeDeployment(dep);
    console.log("Fee settings deployed.");
  }
  if (!dep.paydayRef) {
    const c = new PaydayContract({ provider, network, networkId: env.networkId, wallet, deployment: dep });
    const built = await c.publishReferenceScript();
    await built.sign();
    await built.submit();
    await confirm(built, provider);
    dep = { ...dep, paydayRef: { txHash: built.txHash, outputIndex: 0 } };
    writeDeployment(dep);
    console.log("Payday reference script published.");
  }
  printDeployment(dep);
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
  const dep = readDeployment(name);
  if (!dep) throw new Error(`Deploy first (no deployments/${name}.json).`);
  const c = new PaydayContract({ provider, network, networkId: env.networkId, wallet, deployment: dep });
  for (const p of await c.pots())
    console.log(`${p.id}  team ${p.datum.team.threshold}-of-${p.datum.team.members.length}  payees ${p.datum.payees.length}  balance ${p.balance}`);
}

function printDeployment(dep: Deployment) {
  // Addresses only need the testnet prefix; devnet and preprod share it.
  const s = resolveScripts(dep, new TxBuilder({ network: "preprod" }));
  console.log(`Settings policy id:  ${s.settingsPolicyId}`);
  console.log(`Settings address:    ${s.settingsAddress}`);
  console.log(`Payday script hash:  ${s.paydayHash}  (pot NFT policy id)`);
  console.log(`Payday address:      ${s.paydayAddress}`);
  console.log(`Reference script:    ${dep.paydayRef?.txHash}#${dep.paydayRef?.outputIndex}`);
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
  const dep = readDeployment(name);
  console.log(`Network: ${name}. Deployment: ${dep ? "recorded" : "none yet (run deploy)"}.`);
  if (dep) printDeployment(dep);
}

async function main() {
  const parsed = parseTarget(process.argv.slice(2));
  target = parsed.target;
  const [cmd, ...args] = parsed.rest;
  const run: Record<string, () => Promise<void>> = {
    deploy: () => deploy(args[0] ?? "100", args[1] ?? ""),
    "mint-pdusd": () => mintPdusd(args[0] ?? "100000", args[1]),
    pots,
  };
  await (run[cmd ?? ""] ?? status)();
}

main().catch((e) => {
  console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
