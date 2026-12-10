// Payday deploy command.
//
//   tsx src/deploy.ts --dry-run              show what a preprod deploy would do; signs nothing
//   tsx src/deploy.ts --submit               deploy to preprod with the key named in .env
//   tsx src/deploy.ts --network devnet ...   the same against a local Yaci devnet
//
// .env names (values are read, never printed):
//   PAYDAY_DEPLOY_SKEY     path to the deployer's cardano-cli payment signing key file
//   PAYDAY_DEPLOY_ADDRESS  optional: the deployer's address, if its funds sit at a base
//                          address (with a stake part); also lets the dry run price the
//                          real transaction without touching the key
//   PAYDAY_FEE_BPS         protocol fee in basis points, 0 to 500 (default 50 = 0.5%)
//   PAYDAY_FEE_ADDRESS     where fees go (default: the deployer's address)
//   PAYDAY_FEE_DELAY_MS    notice before a fee change applies (default and minimum: 1 day)
import { relative } from "node:path";

import { keySigner, MeshWallet, serializeAddressObj, pubKeyAddress } from "@meshsdk/core";

import {
  assertPreprod,
  waitForTx,
  createProvider,
  loadRootEnv,
  providerSource,
  resolveNetwork,
  type Target,
} from "./chain.js";
import { buildLaunch, type LaunchPlan, planLaunch } from "./launch.js";
import {
  blueprintPath,
  loadBlueprint,
  MIN_FEE_DELAY_MS,
  paymentKeyHash,
  projectRoot,
  SETTINGS_TOKEN_NAME_HEX,
} from "./payday.js";
import { feeSettings, parseArgs, readSigningKey } from "./args.js";
import {
  archiveDeployment,
  type Deployment,
  deploymentPath,
  readDeployment,
  readmeTable,
  toDeployment,
  updateReadme,
  writeDeployment,
} from "./record.js";

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;
const rel = (p: string) => relative(projectRoot, p);
const env = (name: string) => (process.env[name] ?? "").trim();

function describe(plan: LaunchPlan, target: Target) {
  const s = plan.scripts;
  console.log(`
One transaction would:
  1. spend the deployer's UTxO ${plan.seed.txHash}#${plan.seed.outputIndex} (so the fee NFT can only ever be minted once)
  2. mint 1 "payday-fee" NFT under the fee settings policy ${s.settingsPolicyId}
  3. lock it at ${s.settingsAddress}
     with the fee: ${plan.fee.feeBps} bps (${(plan.fee.feeBps / 100).toFixed(2)}% of each payout), paid to ${plan.fee.feeAddress}
     a fee change needs ${plan.applyDelayMs / 3_600_000} hours' notice; key ${plan.deployerKeyHash} proposes and applies
  4. keep the pot script (${s.paydayScript.length / 2} bytes, hash ${s.paydayPolicyId}) as a reference script
     at ${s.referenceAddress}, an address nobody can spend from
  5. need the signature of key ${plan.deployerKeyHash}

Teams then create pots at ${s.potAddress}
(or the same script with their own stake key).

Afterwards it writes ${rel(deploymentPath(target))}${target === "preprod" ? " and this table into README.md:" : "."}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  loadRootEnv();

  const blueprint = loadBlueprint();
  if (!blueprint) throw new Error(`No blueprint at ${rel(blueprintPath)}. Run \`just build\` first.`);

  if (args.target === "preprod" && env("CARDANO_NETWORK") !== "preprod") {
    throw new Error("CARDANO_NETWORK in .env is not preprod. Payday deploys to preprod only.");
  }

  const networkId = 0 as const;
  const title = args.mode === "dry-run" ? "DRY RUN: nothing is signed or sent" : "SUBMIT";
  console.log(`Payday deploy (${args.target}) ${title}`);
  console.log(`Blueprint: ${rel(blueprintPath)}`);

  // ------------------------------------------------------------ dry run
  if (args.mode === "dry-run") {
    const address = args.address || env("PAYDAY_DEPLOY_ADDRESS");
    const source = providerSource(args.target);
    if (!address || !source) {
      // Offline: no chain, no key. Real hashes depend on the seed UTxO the
      // real run picks, so these are example values.
      const exampleKeyHash = "00000000000000000000000000000000000000000000000000000001";
      const exampleAddress = serializeAddressObj(pubKeyAddress(exampleKeyHash), networkId);
      const { fee, applyDelayMs } = feeSettings(address || exampleAddress);
      const plan = planLaunch(
        blueprint,
        { txHash: "0".repeat(64), outputIndex: 0 },
        address || exampleAddress,
        fee,
        applyDelayMs,
        networkId,
      );
      console.log(
        `Offline plan: ${!address ? "no deployer address (PAYDAY_DEPLOY_ADDRESS or --address)" : "no provider key in .env"}, ` +
          "so the seed UTxO" + (!address ? " and deployer key are examples" : " is an example") +
          ". Script hashes depend on the seed; the real run prints and records the real ones.",
      );
      describe(plan, args.target);
      if (args.target === "preprod") {
        console.log("\n" + readmeTable(null).replace(/not deployed yet/g, "(filled in by the real run)"));
      }
      return;
    }
    const provider = createProvider(args.target);
    if (args.target === "preprod") await assertPreprod(provider);
    const { fee, applyDelayMs } = feeSettings(address);
    const launch = await buildLaunch({
      blueprint,
      provider,
      network: await resolveNetwork(args.target, provider),
      networkId,
      deployerAddress: address,
      fee,
      applyDelayMs,
    });
    console.log(`Provider: ${source}. Built against the deployer's real UTxOs; not signed, not sent.`);
    describe(launch, args.target);
    if (args.target === "preprod") {
      console.log("\n" + readmeTable(toDeployment(args.target, launch)));
    }
    const locked = launch.built.outputs
      .filter((o) => !o.change)
      .reduce((acc, o) => acc + BigInt(o.value.lovelace ?? 0), 0n);
    console.log(`\nTransaction fee: ${ada(launch.built.fee)}. ADA held in the two new outputs: ${ada(locked)}.`);
    console.log(`Size: ${launch.built.tx.length / 2} bytes. Script budget: ${launch.built.exUnits.mem} mem, ${launch.built.exUnits.steps} steps.`);
    return;
  }

  // ------------------------------------------------------------ submit
  const provider = createProvider(args.target);
  if (args.target === "preprod") await assertPreprod(provider);

  const outPath = deploymentPath(args.target);
  const previous = readDeployment(args.target);
  if (previous && previous.status === "pending") {
    // An earlier run sent the launch but didn't see it land. Finish that one;
    // never send a second launch while the first may still be on its way.
    const outs = await provider.fetchUTxOs(previous.launchTx).catch(() => []);
    if (outs.length === 0) {
      throw new Error(
        `${rel(outPath)} records launch ${previous.launchTx} as sent but not yet seen on chain. ` +
          "Check it on the explorer and run this again later. Nothing was sent now. " +
          `If it never shows up, that send failed: delete ${rel(outPath)} and run again.`,
      );
    }
    confirm(previous, args.target);
    return;
  }
  if (previous && args.target === "preprod" && !args.again) {
    throw new Error(`${rel(outPath)} already exists: Payday is already deployed. Pass --again to deploy a second copy.`);
  }

  const skeyPath = env("PAYDAY_DEPLOY_SKEY");
  if (!skeyPath) throw new Error("Set PAYDAY_DEPLOY_SKEY in .env to the path of the deployer's payment signing key.");
  const cborHex = readSigningKey(skeyPath);
  const wallet = new MeshWallet({ networkId, fetcher: provider, submitter: provider, key: { type: "cli", payment: cborHex } });
  await wallet.init();
  const keyAddress = await wallet.getChangeAddress();
  const deployerAddress = env("PAYDAY_DEPLOY_ADDRESS") || keyAddress;
  if (paymentKeyHash(deployerAddress) !== paymentKeyHash(keyAddress)) {
    throw new Error("PAYDAY_DEPLOY_ADDRESS is not an address of the key in PAYDAY_DEPLOY_SKEY.");
  }

  const { fee, applyDelayMs } = feeSettings(deployerAddress);
  const launch = await buildLaunch({
    blueprint,
    provider,
    network: await resolveNetwork(args.target, provider),
    networkId,
    deployerAddress,
    fee,
    applyDelayMs,
  });
  describe(launch, args.target);
  if (previous) console.log(`\nThe earlier deployment record is kept as ${rel(archiveDeployment(previous))}.`);
  console.log(`\nTransaction fee: ${ada(launch.built.fee)}. Signing and sending ${launch.built.txHash} ...`);
  await launch.built.sign({ signers: keySigner(cborHex) });
  // Record before sending: if the wait below fails, a rerun finds this
  // record and checks the chain instead of launching a second copy.
  const pending = toDeployment(args.target, launch);
  writeDeployment(pending);
  await launch.built.submit();
  console.log(`Sent; recorded as pending in ${rel(outPath)}. Waiting for it to land in a block ...`);
  try {
    await waitForTx(launch.built, provider, 600_000);
  } catch {
    throw new Error(
      `Sent ${launch.built.txHash}, but it hasn't been seen in a block yet. ` +
        "Run the same command again in a few minutes: it checks the chain and finishes the record. It won't send again.",
    );
  }
  confirm(pending, args.target);
  console.log(`\nSettings NFT unit: ${launch.scripts.settingsPolicyId}${SETTINGS_TOKEN_NAME_HEX}`);
}

/** Mark a launch seen on chain, and fill in the README table for preprod. */
function confirm(d: Deployment, target: Target) {
  const done: Deployment = { ...d, status: "confirmed" };
  console.log(`Launch ${d.launchTx} is on chain. Recorded ${rel(writeDeployment(done))}.`);
  if (target === "preprod") {
    console.log(updateReadme(done) ? "README.md table updated." : "README.md has no deployment table markers; table not written.");
    console.log(`Explorer: https://preprod.cardanoscan.io/transaction/${d.launchTx}`);
  }
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
