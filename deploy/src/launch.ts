// The launch transaction: one transaction that
//   1. spends a seed UTxO of the deployer and mints the fee settings NFT
//      (ContractsLibrary settings, Payday's fee rules on top),
//   2. locks it at the settings script with the starting FeeConfig, and
//   3. keeps the pot script as a reference script at an address nobody can
//      spend from, so pot transactions don't have to carry it.
import { guard, mint, output, spend, TxBuilder } from "@meshsdk/core";
import type { BuiltTx, NetworkInput, Payer, UTxO } from "@meshsdk/core";

import type { ChainProvider } from "./chain.js";
import {
  type Blueprint,
  type DeployScripts,
  deriveScripts,
  type FeeConfig,
  LANGUAGE_VERSION,
  MAX_FEE_BPS,
  paymentKeyHash,
  SETTINGS_TOKEN_NAME_HEX,
  settingsDatum,
  settingsMintRedeemer,
} from "./payday.js";

export type LaunchInput = {
  blueprint: Blueprint;
  provider: ChainProvider;
  network: NetworkInput;
  networkId: 0 | 1;
  /** The deployer: pays, signs, and holds the fee-change keys. */
  deployerAddress: string;
  /** UTxOs the build may use; read from the provider when left out. */
  utxos?: UTxO[];
  /** Who pays; the deployer's address (read through the provider) when left out. */
  payer?: Payer;
  fee: FeeConfig;
  applyDelayMs: number;
};

export type LaunchPlan = {
  seed: { txHash: string; outputIndex: number };
  deployerKeyHash: string;
  fee: FeeConfig;
  applyDelayMs: number;
  scripts: DeployScripts;
};

export type Launch = LaunchPlan & { built: BuiltTx };

/** A UTxO holding only ADA, enough to be worth spending as the seed. */
export function pickSeed(utxos: UTxO[]): UTxO {
  const seed = utxos.find(
    (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0].quantity) >= 5_000_000n,
  );
  if (!seed) throw new Error("The deployer needs a UTxO with at least 5 ADA and no tokens.");
  return seed;
}

export function planLaunch(
  blueprint: Blueprint,
  seed: { txHash: string; outputIndex: number },
  deployerAddress: string,
  fee: FeeConfig,
  applyDelayMs: number,
  networkId: 0 | 1,
): LaunchPlan {
  if (!Number.isInteger(fee.feeBps) || fee.feeBps < 0 || fee.feeBps > MAX_FEE_BPS) {
    throw new Error(`The fee must be a whole number of basis points from 0 to ${MAX_FEE_BPS}.`);
  }
  const deployerKeyHash = paymentKeyHash(deployerAddress);
  const scripts = deriveScripts(blueprint, {
    seed,
    proposeKeyHash: deployerKeyHash,
    applyKeyHash: deployerKeyHash,
    applyDelayMs,
    networkId,
  });
  return { seed, deployerKeyHash, fee, applyDelayMs, scripts };
}

/** Build (not sign, not send) the launch transaction. */
export async function buildLaunch(input: LaunchInput): Promise<Launch> {
  const utxos = input.utxos ?? (await input.provider.fetchAddressUTxOs(input.deployerAddress));
  const seedUtxo = pickSeed(utxos);
  const seed = { txHash: seedUtxo.input.txHash, outputIndex: seedUtxo.input.outputIndex };
  const plan = planLaunch(
    input.blueprint,
    seed,
    input.deployerAddress,
    input.fee,
    input.applyDelayMs,
    input.networkId,
  );
  const { scripts } = plan;
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const built = await builder.build(
    [
      spend.pubKey({ utxo: seedUtxo, label: "seed" }),
      mint.plutus({
        script: { code: scripts.settingsScript, version: LANGUAGE_VERSION },
        redeemer: {
          data: (tx) => ({ type: "JSON", content: settingsMintRedeemer(tx.output("settings")) }),
        },
        assets: { [SETTINGS_TOKEN_NAME_HEX]: 1n },
        label: "settingsNft",
      }),
      output({
        address: scripts.settingsAddress,
        value: { [scripts.settingsUnit]: 1n },
        datum: { type: "inline", data: { type: "JSON", content: settingsDatum(input.fee) } },
        label: "settings",
      }),
      output({
        address: scripts.referenceAddress,
        value: {},
        scriptRef: { code: scripts.paydayScript, version: LANGUAGE_VERSION },
        label: "potScript",
      }),
      // The library checks the launch is authorised by the apply key.
      guard.pubKey({ keyHash: plan.deployerKeyHash, label: "applyKey" }),
    ],
    { payer: input.payer ?? input.deployerAddress },
  );
  return { ...plan, built };
}
