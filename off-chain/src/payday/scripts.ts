// Payday's scripts, parameterized as spec/payday.md §6 describes, and the
// public facts of one deployment (what a README lists and an app needs).
// Pure: no network access.

import {
  applyParamsToScript,
  resolveNativeScriptHash,
  resolveScriptHash,
  stringToHex,
  type NativeScript,
} from "@meshsdk/core";
import type { TxBuilder } from "@meshsdk/core";

import { findValidator, requireBlueprint, type Blueprint } from "../blueprint.js";
import { keyCredentialData, outputReferenceData } from "./data.js";

export const LANGUAGE_VERSION = "V3" as const;
/** A fee change can't take effect with less than a day's notice (enforced on chain). */
export const MIN_FEE_DELAY_MS = 86_400_000;
export const SETTINGS_TOKEN_NAME = stringToHex("payday-fee");

/** Everything that fixes one Payday deployment. All of it is public. */
export type Deployment = {
  network: string;
  settings: {
    seedTxHash: string;
    seedIndex: number;
    proposeAuthKeyHash: string;
    applyAuthKeyHash: string;
    applyDelayMs: number;
    tokenName: string;
    /** Where the settings UTxO sits (holds its NFT + the fee). */
    utxo?: { txHash: string; outputIndex: number };
  };
  /** The payday script published as a reference script, at an address no one can spend. */
  paydayRef?: { txHash: string; outputIndex: number };
  /** The test stablecoin minted for the demo (mainnet uses USDCx). */
  testDollar?: { unit: string; policyId: string; name: string; label: string; issuerKeyHash: string };
};

export type PaydayScripts = {
  settingsCode: string;
  settingsPolicyId: string;
  settingsAddress: string;
  settingsUnit: string;
  paydayCode: string;
  paydayHash: string;
  paydayAddress: string;
  /** Address of the always-false native script that holds the reference script. */
  refLockAddress: string;
};

/**
 * The launch record the deploy component writes to deployments/<network>.json
 * (deploy/src/record.ts). The app reads this: public facts only.
 */
export type LaunchRecord = {
  network: string;
  /** "pending" while the launch transaction is on its way; build nothing from it until "confirmed". */
  status?: "pending" | "confirmed";
  settings: { policyId: string; tokenNameHex: string; address: string; utxo: string };
  pot: { scriptHash: string; policyId: string; address: string; referenceScriptUtxo: string };
  fee: { bps: number; address: string };
  testDollar?: { unit: string; label: string };
};

const ref = (s: string) => {
  const [txHash, i] = s.split("#");
  return { txHash, outputIndex: Number(i) };
};

/** What PaydayContract needs from a launch record (scripts run by reference). */
export function scriptsFromRecord(r: LaunchRecord): PaydayScripts & { paydayRef: { txHash: string; outputIndex: number } } {
  return {
    settingsCode: "",
    settingsPolicyId: r.settings.policyId,
    settingsAddress: r.settings.address,
    settingsUnit: r.settings.policyId + r.settings.tokenNameHex,
    paydayCode: "",
    paydayHash: r.pot.scriptHash,
    paydayAddress: r.pot.address,
    refLockAddress: "",
    paydayRef: ref(r.pot.referenceScriptUtxo),
  };
}

/** A native script no transaction can satisfy: "any of nothing". */
export const LOCK_FOREVER: NativeScript = { type: "any", scripts: [] };

/** The settings validator applied to its five parameters. */
export function settingsScript(
  d: Deployment["settings"],
  blueprint: Blueprint = requireBlueprint(),
): string {
  return applyParamsToScript(
    findValidator(blueprint, "payday_settings.mint"),
    [
      outputReferenceData(d.seedTxHash, d.seedIndex),
      keyCredentialData(d.proposeAuthKeyHash),
      keyCredentialData(d.applyAuthKeyHash),
      d.applyDelayMs,
      d.tokenName,
    ],
    "Mesh",
  );
}

/** The payday validator applied to where the fee settings live. */
export function paydayScript(
  settingsPolicyId: string,
  settingsTokenName: string,
  blueprint: Blueprint = requireBlueprint(),
): string {
  return applyParamsToScript(
    findValidator(blueprint, "payday.mint"),
    [settingsPolicyId, settingsTokenName],
    "Mesh",
  );
}

export function resolveScripts(dep: Deployment, builder: TxBuilder): PaydayScripts {
  const settingsCode = settingsScript(dep.settings);
  const settingsPolicyId = resolveScriptHash(settingsCode, LANGUAGE_VERSION);
  const paydayCode = paydayScript(settingsPolicyId, dep.settings.tokenName);
  const paydayHash = resolveScriptHash(paydayCode, LANGUAGE_VERSION);
  return {
    settingsCode,
    settingsPolicyId,
    settingsAddress: builder.scriptAddress({ code: settingsCode, version: LANGUAGE_VERSION }),
    settingsUnit: settingsPolicyId + dep.settings.tokenName,
    paydayCode,
    paydayHash,
    paydayAddress: builder.scriptAddress({ code: paydayCode, version: LANGUAGE_VERSION }),
    refLockAddress: builder.scriptAddress(LOCK_FOREVER),
  };
}

/** A single-signature minting policy for the demo's test dollar. */
export const testDollarPolicy = (issuerKeyHash: string): NativeScript => ({
  type: "all",
  scripts: [{ type: "sig", keyHash: issuerKeyHash }],
});
export const testDollarPolicyId = (issuerKeyHash: string) =>
  resolveNativeScriptHash(testDollarPolicy(issuerKeyHash));
