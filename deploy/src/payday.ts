// Payday on-chain shapes, encoded for MeshJS. Pure: no network, no keys.
//
// Everything here mirrors on-chain/lib/payroll/types.ak and the parameters of
// the two validators in the blueprint. If those change, change this file in
// the same commit (spec/payday.md is the statement of intent for both).
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyParamsToScript,
  byteString,
  conStr,
  conStr0,
  conStr1,
  deserializeAddress,
  integer,
  list,
  none,
  outputReference,
  pubKeyAddress,
  resolveNativeScriptHash,
  resolveScriptHash,
  scriptAddress,
  serializeNativeScript,
  serializePlutusScript,
  some,
  stringToHex,
} from "@meshsdk/core";

import { feeAddressProblem } from "./feeAddress.js";
import type { NativeScript, PlutusData } from "@meshsdk/core";
import { blake2b } from "@noble/hashes/blake2b";

export const LANGUAGE_VERSION = "V3" as const;

/** Name of the fee settings NFT ("payday-fee"), the same on every network. */
export const SETTINGS_TOKEN_NAME_HEX = stringToHex("payday-fee");

/** On-chain limits, copied from on-chain/lib/payroll/rules.ak. */
export const MAX_FEE_BPS = 500;
export const MIN_FEE_DELAY_MS = 86_400_000;
export const ADA_POT_FLOOR = 20_000_000n;

// ---------------------------------------------------------------- blueprint

export type Blueprint = {
  validators: { title: string; compiledCode: string; hash: string }[];
};

const here = dirname(fileURLToPath(import.meta.url));
export const projectRoot = resolve(here, "..", "..");
export const blueprintPath = resolve(projectRoot, "blueprint", "plutus.json");

/** The blueprint written by the on-chain build, or null when it is absent. */
export function loadBlueprint(path = blueprintPath): Blueprint | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as Blueprint;
}

function compiled(blueprint: Blueprint, title: string): string {
  const v = blueprint.validators.find((x) => x.title === title);
  if (!v) throw new Error(`Validator ${title} is not in the blueprint. Run \`just build\` first.`);
  return v.compiledCode;
}

// ---------------------------------------------------------------- data

export type SeedRef = { txHash: string; outputIndex: number };

/** `cardano/address.Credential`: VerificationKey(hash) = 0, Script(hash) = 1. */
export const keyCredential = (keyHash: string) => conStr0([byteString(keyHash)]);

/** A bech32 address as `cardano/address.Address` data. */
export function addressData(bech32: string): PlutusData {
  const a = deserializeAddress(bech32);
  const stake = a.stakeCredentialHash || a.stakeScriptCredentialHash || undefined;
  const stakeIsScript = !a.stakeCredentialHash && !!a.stakeScriptCredentialHash;
  if (a.pubKeyHash) return pubKeyAddress(a.pubKeyHash, stake, stakeIsScript);
  if (a.scriptHash) return scriptAddress(a.scriptHash, stake, stakeIsScript);
  throw new Error("Address has no payment credential");
}

/** The payment key hash of a key address (throws for a script address). */
export function paymentKeyHash(bech32: string): string {
  const { pubKeyHash } = deserializeAddress(bech32);
  if (!pubKeyHash) throw new Error("Expected a key address, not a script address");
  return pubKeyHash;
}

export type FeeConfig = { feeBps: number; feeAddress: string };

/** `FeeConfig { fee_bps, fee_address }`. */
export function feeConfigData(fee: FeeConfig) {
  // A fee address no output can reach would stop every claim that owes a fee (feeAddress.ts).
  const problem = feeAddressProblem(fee.feeAddress, fee.feeAddress.startsWith("addr_test") ? "testnet" : "mainnet");
  if (problem) throw new Error(problem);
  return conStr0([integer(fee.feeBps), addressData(fee.feeAddress)]);
}

/** Library `SettingsDatum { current, next: None, next_apply: None }` at launch. */
export const settingsDatum = (fee: FeeConfig) => conStr0([feeConfigData(fee), none(), none()]);

/** Library settings `MintRedeemer.Mint { out_ix }`. */
export const settingsMintRedeemer = (outIx: number) => conStr0([integer(outIx)]);

export type PayUnit = { policy: string; name: string };
export const ADA: PayUnit = { policy: "", name: "" };

export type Payee = {
  address: string;
  amount: bigint;
  start: number;
  period: number;
  claimed: bigint;
  end?: number;
};

export type Team = { members: string[]; threshold: number };

export type PotDatum = { team: Team; unit: PayUnit; payees: Payee[] };

export const teamData = (t: Team) =>
  conStr0([list(t.members.map((m) => byteString(m))), integer(t.threshold)]);

export const payeeData = (p: Payee) =>
  conStr0([
    addressData(p.address),
    integer(p.amount),
    integer(p.start),
    integer(p.period),
    integer(p.claimed),
    p.end === undefined ? none() : some(integer(p.end)),
  ]);

export const potDatumData = (d: PotDatum) =>
  conStr0([
    teamData(d.team),
    conStr0([byteString(d.unit.policy), byteString(d.unit.name)]),
    list(d.payees.map(payeeData)),
  ]);

/** Pot mint redeemers: `Create { seed, out_ix }` = 0, `Burn` = 1. */
export const createPotRedeemer = (seed: SeedRef, outIx: number) =>
  conStr0([outputReference(seed.txHash, seed.outputIndex), integer(outIx)]);
export const burnPotRedeemer = () => conStr1([]);

/** Pot spend redeemers, in `PotAction` constructor order. */
export const potAction = {
  claim: (index: number, amount: bigint) => conStr0([integer(index), integer(amount)]),
  topUp: () => conStr1([]),
  addPayee: (p: Payee) => conStr(2, [payeeData(p)]),
  cancelPayee: (index: number, end: number) => conStr(3, [integer(index), integer(end)]),
  removePayee: (index: number) => conStr(4, [integer(index)]),
  withdraw: () => conStr(5, []),
  updateTeam: (t: Team) => conStr(6, [teamData(t)]),
  close: () => conStr(7, []),
};

/** Pot NFT name: blake2b_256(seed tx id ++ 2-byte big-endian output index). */
export function potTokenName(seed: SeedRef): string {
  const bytes = Buffer.concat([
    Buffer.from(seed.txHash, "hex"),
    Buffer.from([(seed.outputIndex >> 8) & 0xff, seed.outputIndex & 0xff]),
  ]);
  return Buffer.from(blake2b(bytes, { dkLen: 32 })).toString("hex");
}

// ---------------------------------------------------------------- payroll maths
// Off-chain copies of rules.ak, for building claims and withdrawals.

export function earned(p: Payee, t: number): bigint {
  const until = p.end === undefined ? t : Math.min(t, p.end);
  if (until <= p.start) return 0n;
  return BigInt(Math.floor((until - p.start) / p.period)) * p.amount;
}

export const owed = (p: Payee, t: number) => {
  const o = earned(p, t) - p.claimed;
  return o > 0n ? o : 0n;
};

export const protocolFee = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;

export const reserve = (p: Payee, t: number) => owed(p, t) + protocolFee(owed(p, t), MAX_FEE_BPS);

export const reserveTotal = (ps: Payee[], t: number) => ps.reduce((acc, p) => acc + reserve(p, t), 0n);

// ---------------------------------------------------------------- scripts

export type DeployParams = {
  /** The UTxO the settings mint spends, so the policy can mint only once. */
  seed: SeedRef;
  /** Key allowed to propose a fee change. */
  proposeKeyHash: string;
  /** Key allowed to apply a proposed change (after the delay) and to launch. */
  applyKeyHash: string;
  /** Notice before a fee change applies, in ms (at least one day). */
  applyDelayMs: number;
  networkId: 0 | 1;
};

export type DeployScripts = {
  settingsScript: string;
  /** Settings policy id = settings script hash (mint and spend are one validator). */
  settingsPolicyId: string;
  settingsAddress: string;
  settingsUnit: string;
  paydayScript: string;
  /** Pot NFT policy id = pot script hash (one multivalidator). */
  paydayPolicyId: string;
  /** Pot address with no stake part, the only one the app reads and writes pots at. */
  potAddress: string;
  /** Where the pot script is kept as a reference script: a native script nobody can satisfy. */
  referenceAddress: string;
  referenceLock: NativeScript;
};

/**
 * Nobody can ever satisfy `any []`, so an output locked by it stays put
 * forever: a safe home for the pot reference script.
 */
export const ALWAYS_FAIL: NativeScript = { type: "any", scripts: [] };

export function deriveScripts(blueprint: Blueprint, p: DeployParams): DeployScripts {
  if (p.applyDelayMs < MIN_FEE_DELAY_MS) {
    throw new Error(`The fee change delay must be at least ${MIN_FEE_DELAY_MS} ms (one day).`);
  }
  const settingsScript = applyParamsToScript(
    compiled(blueprint, "payday_settings.payday_settings.mint"),
    [
      outputReference(p.seed.txHash, p.seed.outputIndex),
      keyCredential(p.proposeKeyHash),
      keyCredential(p.applyKeyHash),
      integer(p.applyDelayMs),
      byteString(SETTINGS_TOKEN_NAME_HEX),
    ],
    "JSON",
  );
  const settingsPolicyId = resolveScriptHash(settingsScript, LANGUAGE_VERSION);
  const paydayScript = applyParamsToScript(
    compiled(blueprint, "payday.payday.spend"),
    [byteString(settingsPolicyId), byteString(SETTINGS_TOKEN_NAME_HEX)],
    "JSON",
  );
  const paydayPolicyId = resolveScriptHash(paydayScript, LANGUAGE_VERSION);
  const plutusAddress = (code: string) =>
    serializePlutusScript({ code, version: LANGUAGE_VERSION }, undefined, p.networkId).address;
  return {
    settingsScript,
    settingsPolicyId,
    settingsAddress: plutusAddress(settingsScript),
    settingsUnit: settingsPolicyId + SETTINGS_TOKEN_NAME_HEX,
    paydayScript,
    paydayPolicyId,
    potAddress: plutusAddress(paydayScript),
    referenceAddress: serializeNativeScript(ALWAYS_FAIL, undefined, p.networkId).address,
    referenceLock: ALWAYS_FAIL,
  };
}

export const alwaysFailHash = () => resolveNativeScriptHash(ALWAYS_FAIL);
