import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { planLaunch } from "../src/launch.js";
import {
  ADA,
  deriveScripts,
  earned,
  loadBlueprint,
  MIN_FEE_DELAY_MS,
  potTokenName,
  protocolFee,
  reserve,
  SETTINGS_TOKEN_NAME_HEX,
} from "../src/payday.js";
import { readmeTable, updateReadme, type Deployment } from "../src/record.js";

const blueprint = loadBlueprint();
const keyHash = "11".repeat(28);
const address = serializeAddressObj(pubKeyAddress(keyHash), 0);
const seed = { txHash: "ab".repeat(32), outputIndex: 1 };
const params = { seed, proposeKeyHash: keyHash, applyKeyHash: keyHash, applyDelayMs: MIN_FEE_DELAY_MS, networkId: 0 as const };

describe("payroll maths matches rules.ak", () => {
  const payee = { address, amount: 100n, start: 1000, period: 100, claimed: 0n };
  it("pays whole periods only", () => {
    expect(earned(payee, 1099)).toBe(0n);
    expect(earned(payee, 1100)).toBe(100n);
    expect(earned(payee, 1350)).toBe(300n);
    expect(earned({ ...payee, end: 1200 }, 5000)).toBe(200n);
  });
  it("rounds the fee down", () => {
    expect(protocolFee(199n, 50)).toBe(0n);
    expect(protocolFee(200n, 50)).toBe(1n);
    expect(protocolFee(1_000_000n, 50)).toBe(5000n);
  });
  it("reserves owed pay plus the fee at the 5% cap", () => {
    expect(reserve(payee, 1350)).toBe(315n);
  });
  it("names a pot after its seed, uniquely", () => {
    const a = potTokenName(seed);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(potTokenName({ ...seed, outputIndex: 2 })).not.toBe(a);
    expect(potTokenName(seed)).toBe(a);
  });
  it("uses ADA as an empty policy and name", () => {
    expect(ADA).toEqual({ policy: "", name: "" });
  });
});

describe.skipIf(!blueprint)("scripts derived from the blueprint", () => {
  it("ties the pot script to the settings policy", () => {
    const s = deriveScripts(blueprint!, params);
    expect(s.settingsPolicyId).toMatch(/^[0-9a-f]{56}$/);
    expect(s.settingsUnit).toBe(s.settingsPolicyId + SETTINGS_TOKEN_NAME_HEX);
    expect(deserializeAddress(s.potAddress).scriptHash).toBe(s.paydayPolicyId);
    expect(deserializeAddress(s.settingsAddress).scriptHash).toBe(s.settingsPolicyId);
    expect(s.referenceAddress).not.toBe(s.potAddress);
  });
  it("gives each seed its own settings policy and pot script", () => {
    const a = deriveScripts(blueprint!, params);
    const b = deriveScripts(blueprint!, { ...params, seed: { ...seed, outputIndex: 2 } });
    expect(b.settingsPolicyId).not.toBe(a.settingsPolicyId);
    expect(b.paydayPolicyId).not.toBe(a.paydayPolicyId);
  });
  it("refuses a fee change delay under one day", () => {
    expect(() => deriveScripts(blueprint!, { ...params, applyDelayMs: MIN_FEE_DELAY_MS - 1 })).toThrow(/one day/);
  });
  it("refuses a fee above the 5% cap", () => {
    expect(() => planLaunch(blueprint!, seed, address, { feeBps: 501, feeAddress: address }, MIN_FEE_DELAY_MS, 0)).toThrow(/0 to 500/);
    expect(planLaunch(blueprint!, seed, address, { feeBps: 500, feeAddress: address }, MIN_FEE_DELAY_MS, 0).deployerKeyHash).toBe(keyHash);
  });
});

describe("README deployment table", () => {
  const d: Deployment = {
    network: "preprod",
    deployedAt: "2026-12-10T00:00:00.000Z",
    launchTx: "cd".repeat(32),
    settings: { policyId: "aa".repeat(28), tokenNameHex: SETTINGS_TOKEN_NAME_HEX, address: "addr_test1settings", utxo: `${"cd".repeat(32)}#0` },
    pot: { scriptHash: "bb".repeat(28), policyId: "bb".repeat(28), address: "addr_test1pot", referenceScriptUtxo: `${"cd".repeat(32)}#1`, referenceScriptLockHash: "ee".repeat(28) },
    fee: { bps: 50, address: "addr_test1fee", changeDelayMs: MIN_FEE_DELAY_MS, proposeAndApplyKeyHash: keyHash },
  };
  it("replaces only the text between its markers", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-readme-"));
    const path = join(dir, "README.md");
    writeFileSync(path, `# Title\n\nBefore.\n\n${readmeTable(null)}\n\nAfter.\n`);
    expect(updateReadme(d, path)).toBe(true);
    const text = readFileSync(path, "utf-8");
    expect(text.startsWith("# Title\n\nBefore.\n\n")).toBe(true);
    expect(text.endsWith("\n\nAfter.\n")).toBe(true);
    expect(text).toContain("| Pot address (no stake part) | `addr_test1pot` |");
    expect(text).toContain("| Protocol fee | 50 bps (0.50%) |");
    expect(text).not.toContain("not deployed yet");
    // Running it twice gives the same file.
    updateReadme(d, path);
    expect(readFileSync(path, "utf-8")).toBe(text);
  });
  it("leaves a README without markers alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-readme-"));
    const path = join(dir, "README.md");
    writeFileSync(path, "# No table\n");
    expect(updateReadme(d, path)).toBe(false);
    expect(readFileSync(path, "utf-8")).toBe("# No table\n");
  });
});
