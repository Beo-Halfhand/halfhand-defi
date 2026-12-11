import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

import { deserializeAddress, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { feeSettings, keyAddress, keyFilePath, MAX_FEE_DELAY_MS, parseArgs, readSigningKey } from "../src/args.js";
import { planLaunch } from "../src/launch.js";
import {
  ADA,
  deriveScripts,
  earned,
  loadBlueprint,
  MIN_FEE_DELAY_MS,
  potDatumData,
  potTokenName,
  protocolFee,
  reserve,
  SETTINGS_TOKEN_NAME_HEX,
  settingsDatum,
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

describe("datums match the Aiken types byte for byte", () => {
  // Decoded by hand: Constr 0 = d879, Constr 1 (None) = d87a, fields in the
  // order of on-chain/lib/payroll/types.ak and the library SettingsDatum.
  it("SettingsDatum { current: FeeConfig { 50, key address }, next: None, next_apply: None }", () => {
    expect(serializeData(settingsDatum({ feeBps: 50, feeAddress: address }), "JSON")).toBe(
      "d8799fd8799f1832d8799fd8799f581c" + "11".repeat(28) + "ffd87a80ffffd87a80d87a80ff",
    );
  });
  it("PotDatum { team 1-of-1, unit ADA, one payee }", () => {
    const d = potDatumData({
      team: { members: ["22".repeat(28)], threshold: 1 },
      unit: ADA,
      payees: [{ address, amount: 100n, start: 1000, period: 100, claimed: 0n }],
    });
    expect(serializeData(d, "JSON")).toBe(
      "d8799fd8799f9f581c" + "22".repeat(28) + "ff01ffd8799f4040ff9fd8799fd8799fd8799f581c" +
        "11".repeat(28) + "ffd87a80ff18641903e8186400d87a80ffffff",
    );
  });
});

describe("command line and .env checks", () => {
  it("never lets a dry run become a real send", () => {
    expect(parseArgs([]).mode).toBe("dry-run");
    expect(parseArgs(["--submit"]).mode).toBe("submit");
    expect(() => parseArgs(["--dry-run", "--submit"])).toThrow(/can't be used together/);
    expect(() => parseArgs(["--submit", "--dry-run"])).toThrow(/can't be used together/);
    expect(() => parseArgs(["--dry-run", "--again"])).toThrow();
    expect(() => parseArgs(["--submit", "--address", address])).toThrow();
    expect(() => parseArgs(["--network", "mainnet"])).toThrow(/preprod or devnet/);
    expect(() => parseArgs(["--force"])).toThrow(/Unknown option/);
  });
  it("checks the fee settings", () => {
    expect(feeSettings(address, {})).toEqual({ fee: { feeBps: 50, feeAddress: address }, applyDelayMs: MIN_FEE_DELAY_MS });
    expect(() => feeSettings(address, { PAYDAY_FEE_BPS: "501" })).toThrow(/0 to 500/);
    expect(() => feeSettings(address, { PAYDAY_FEE_BPS: "0.5" })).toThrow(/whole number/);
    expect(() => feeSettings(address, { PAYDAY_FEE_DELAY_MS: "abc" })).toThrow(/PAYDAY_FEE_DELAY_MS/);
    expect(() => feeSettings(address, { PAYDAY_FEE_DELAY_MS: String(MIN_FEE_DELAY_MS - 1) })).toThrow(/PAYDAY_FEE_DELAY_MS/);
    expect(() => feeSettings(address, { PAYDAY_FEE_DELAY_MS: String(MAX_FEE_DELAY_MS + 1) })).toThrow(/30 days/);
    const mainnet = serializeAddressObj(pubKeyAddress(keyHash), 1);
    expect(() => feeSettings(address, { PAYDAY_FEE_ADDRESS: mainnet })).toThrow(/testnet address/);
    // Review R1: an address no output can reach would stop every claim that owes a fee; refused before anything is built.
    expect(() => feeSettings(address, { PAYDAY_FEE_ADDRESS: "addr_test1gqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygpqgpsclpdq6" })).toThrow(/PAYDAY_FEE_ADDRESS: .*pointer/);
    expect(() => feeSettings(address, { PAYDAY_FEE_ADDRESS: "addr_test1vz4u6dcckye" })).toThrow(/PAYDAY_FEE_ADDRESS: .*length/);
    expect(() => settingsDatum({ feeBps: 50, feeAddress: "addr_test1gqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygpqgpsclpdq6" })).toThrow(/pointer/);
    expect(feeSettings(address, { PAYDAY_FEE_ADDRESS: address }).fee.feeAddress).toBe(address);
  });
  it("uses the key's plain address, as cardano-cli builds it (no stake part)", async () => {
    // RFC 8032 test vector 1 secret key; public, never a real wallet.
    const a = await keyAddress("5820" + "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    const d = deserializeAddress(a);
    expect(a.startsWith("addr_test1v")).toBe(true);
    expect(d.stakeCredentialHash).toBe("");
    expect(d.pubKeyHash).toMatch(/^[0-9a-f]{56}$/);
  });
  it("takes the key file only by absolute path (or ~/), so every component reads the same file", () => {
    expect(() => keyFilePath("payment.skey")).toThrow(/absolute path/);
    expect(() => keyFilePath("./keys/payment.skey")).toThrow(/absolute path/);
    expect(() => keyFilePath("../payment.skey")).toThrow(/absolute path/);
    expect(keyFilePath("/keys/payment.skey")).toBe("/keys/payment.skey");
    expect(keyFilePath("~/keys/payment.skey")).toBe(join(homedir(), "keys/payment.skey"));
    expect(() => readSigningKey("payment.skey")).toThrow(/absolute path/);
  });
  it("reads only a normal cardano-cli payment key, and never echoes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-key-"));
    const good = join(dir, "payment.skey");
    const secret = "5820" + "ab".repeat(32);
    writeFileSync(good, JSON.stringify({ type: "PaymentSigningKeyShelley_ed25519", cborHex: secret }));
    expect(readSigningKey(good)).toBe(secret);
    expect(() => readSigningKey(join(dir, "missing.skey"))).toThrow(/does not point at a file/);
    const bad = join(dir, "bad.skey");
    writeFileSync(bad, "5820" + "cd".repeat(32));
    let message = "";
    try {
      readSigningKey(bad);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/not a cardano-cli signing key file/);
    expect(message).not.toContain("cdcd");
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
    status: "confirmed",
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
  it("leaves a README with duplicate or reversed markers alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-readme-"));
    for (const body of [
      `${readmeTable(null)}\n${readmeTable(null)}\n`,
      "<!-- payday-preprod:end -->\nx\n<!-- payday-preprod:start -->\n",
    ]) {
      const path = join(dir, "README.md");
      writeFileSync(path, body);
      expect(updateReadme(d, path)).toBe(false);
      expect(readFileSync(path, "utf-8")).toBe(body);
    }
  });
  it("leaves a README without markers alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-readme-"));
    const path = join(dir, "README.md");
    writeFileSync(path, "# No table\n");
    expect(updateReadme(d, path)).toBe(false);
    expect(readFileSync(path, "utf-8")).toBe("# No table\n");
  });
});
