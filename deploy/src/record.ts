// What a launch leaves behind: deployments/<network>.json (read by the app)
// and, for preprod, the table in the root README.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Launch } from "./launch.js";
import { alwaysFailHash, projectRoot, SETTINGS_TOKEN_NAME_HEX } from "./payday.js";

export type Deployment = {
  network: string;
  deployedAt: string;
  launchTx: string;
  settings: {
    policyId: string;
    tokenNameHex: string;
    address: string;
    utxo: string;
  };
  pot: {
    scriptHash: string;
    policyId: string;
    address: string;
    referenceScriptUtxo: string;
    referenceScriptLockHash: string;
  };
  fee: { bps: number; address: string; changeDelayMs: number; proposeAndApplyKeyHash: string };
};

export const deploymentPath = (network: string) =>
  resolve(projectRoot, "deployments", `${network}.json`);

export function toDeployment(network: string, launch: Launch): Deployment {
  const out = (label: string) => {
    const o = launch.built.outputs.find((x) => x.label === label);
    if (!o) throw new Error(`The launch transaction has no ${label} output`);
    return `${launch.built.txHash}#${o.outputIndex}`;
  };
  return {
    network,
    deployedAt: new Date().toISOString(),
    launchTx: launch.built.txHash,
    settings: {
      policyId: launch.scripts.settingsPolicyId,
      tokenNameHex: SETTINGS_TOKEN_NAME_HEX,
      address: launch.scripts.settingsAddress,
      utxo: out("settings"),
    },
    pot: {
      scriptHash: launch.scripts.paydayPolicyId,
      policyId: launch.scripts.paydayPolicyId,
      address: launch.scripts.potAddress,
      referenceScriptUtxo: out("potScript"),
      referenceScriptLockHash: alwaysFailHash(),
    },
    fee: {
      bps: launch.fee.feeBps,
      address: launch.fee.feeAddress,
      changeDelayMs: launch.applyDelayMs,
      proposeAndApplyKeyHash: launch.deployerKeyHash,
    },
  };
}

export function writeDeployment(d: Deployment): string {
  const path = deploymentPath(d.network);
  mkdirSync(resolve(projectRoot, "deployments"), { recursive: true });
  writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
  return path;
}

const START = "<!-- payday-preprod:start -->";
const END = "<!-- payday-preprod:end -->";

/** The README table for a deployment (or the empty placeholder). */
export function readmeTable(d: Deployment | null): string {
  const v = (s: string | undefined) => (s ? `\`${s}\`` : "not deployed yet");
  const rows: [string, string | undefined][] = [
    ["Pot script hash (also the pot NFT policy ID)", d?.pot.scriptHash],
    ["Pot address (no stake part)", d?.pot.address],
    ["Pot reference script UTxO", d?.pot.referenceScriptUtxo],
    ["Fee settings policy ID (also its script hash)", d?.settings.policyId],
    ["Fee settings address", d?.settings.address],
    ["Fee settings NFT name (hex of `payday-fee`)", d ? d.settings.tokenNameHex : undefined],
    ["Fee settings UTxO", d?.settings.utxo],
    ["Launch transaction", d?.launchTx],
    ["Protocol fee", d ? `${d.fee.bps} bps (${(d.fee.bps / 100).toFixed(2)}%)` : undefined],
  ];
  return [
    START,
    "| What | Preprod value |",
    "|---|---|",
    ...rows.map(([k, x]) => `| ${k} | ${k === "Protocol fee" && x ? x : v(x)} |`),
    END,
  ].join("\n");
}

/** Replace the table between the markers in README.md. Returns false if the markers are missing. */
export function updateReadme(d: Deployment, path = resolve(projectRoot, "README.md")): boolean {
  if (!existsSync(path)) return false;
  const text = readFileSync(path, "utf-8");
  const a = text.indexOf(START);
  const b = text.indexOf(END);
  if (a < 0 || b < a) return false;
  writeFileSync(path, text.slice(0, a) + readmeTable(d) + text.slice(b + END.length));
  return true;
}
