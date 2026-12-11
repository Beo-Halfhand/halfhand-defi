// Plutus data for Payday, field for field as on-chain/lib/payroll/types.ak and
// spec/payday.md §3–4. The pot's continuation datum is compared EXACTLY on
// chain, so encode and decode must round-trip: keep field order and use the
// same constructor indexes.

import {
  deserializeAddress,
  deserializeDatum,
  mConStr,
  mConStr0,
  mConStr1,
  serializeAddressObj,
  type Data,
} from "@meshsdk/core";

import { feeAddressProblem } from "./feeAddress.js";

// ---------- plain TypeScript shapes ----------

export type PayUnit = { policy: string; name: string }; // ADA = { "", "" }
export const ADA_UNIT: PayUnit = { policy: "", name: "" };

export type Team = { members: string[]; threshold: number };

export type Payee = {
  /** bech32 address: where pay goes, and whose key (or script) may claim. */
  address: string;
  /** Units of the pay unit per completed period. */
  amount: bigint;
  /** POSIX ms of the first period's start. */
  start: number;
  /** Period length in ms. */
  period: number;
  claimed: bigint;
  end: number | null;
};

export type PotDatum = { team: Team; unit: PayUnit; payees: Payee[] };

export type FeeConfig = { feeBps: number; feeAddress: string };

/** "lovelace" for ADA, else policy + hex name, as Mesh values use. */
export const unitKey = (u: PayUnit) => (u.policy === "" ? "lovelace" : u.policy + u.name);
export const unitFromKey = (k: string): PayUnit =>
  k === "lovelace" || k === "" ? ADA_UNIT : { policy: k.slice(0, 56), name: k.slice(56) };

// ---------- encoders (Mesh Data) ----------

const some = (x: Data) => mConStr0([x]);
const none = () => mConStr1([]);

/** Plutus `Credential`: VerificationKey = 0, Script = 1. */
const credential = (hash: string, isScript: boolean) => (isScript ? mConStr1([hash]) : mConStr0([hash]));

/** Plutus `Address` from bech32: Constr0[payment credential, Option<Inline(stake credential)>]. */
export function addressData(bech32: string): Data {
  const a = deserializeAddress(bech32);
  const payment = a.pubKeyHash ? credential(a.pubKeyHash, false) : credential(a.scriptHash, true);
  const stake = a.stakeCredentialHash
    ? some(mConStr0([credential(a.stakeCredentialHash, false)]))
    : a.stakeScriptCredentialHash
      ? some(mConStr0([credential(a.stakeScriptCredentialHash, true)]))
      : none();
  return mConStr0([payment, stake]);
}

export const outputReferenceData = (txHash: string, index: number) => mConStr0([txHash, index]);
export const keyCredentialData = (keyHash: string) => credential(keyHash, false);

export const payeeData = (p: Payee): Data =>
  mConStr0([
    addressData(p.address),
    p.amount,
    p.start,
    p.period,
    p.claimed,
    p.end === null ? none() : some(p.end),
  ]);

export const teamData = (t: Team): Data => mConStr0([t.members, t.threshold]);
export const payUnitData = (u: PayUnit): Data => mConStr0([u.policy, u.name]);

export const potDatumData = (d: PotDatum): Data =>
  mConStr0([teamData(d.team), payUnitData(d.unit), d.payees.map(payeeData)]);

/** `FeeConfig { fee_bps, fee_address }`; refuses a fee address no output could be paid to (feeAddress.ts). */
export function feeConfigData(f: FeeConfig): Data {
  const problem = feeAddressProblem(f.feeAddress, f.feeAddress.startsWith("addr_test") ? "testnet" : "mainnet");
  if (problem) throw new Error(problem);
  return mConStr0([f.feeBps, addressData(f.feeAddress)]);
}

/** ContractsLibrary `SettingsDatum { current, next, next_apply }`. */
export const settingsDatumData = (f: FeeConfig): Data => mConStr0([feeConfigData(f), none(), none()]);

// Redeemers
export const potMint = {
  create: (seedTxHash: string, seedIndex: number, outIx: number) =>
    mConStr0([outputReferenceData(seedTxHash, seedIndex), outIx]),
  burn: () => mConStr1([]),
};
export const potAction = {
  claim: (index: number, amount: bigint) => mConStr(0, [index, amount]),
  topUp: () => mConStr(1, []),
  addPayee: (p: Payee) => mConStr(2, [payeeData(p)]),
  cancelPayee: (index: number, end: number) => mConStr(3, [index, end]),
  removePayee: (index: number) => mConStr(4, [index]),
  withdraw: () => mConStr(5, []),
  updateTeam: (t: Team) => mConStr(6, [teamData(t)]),
  close: () => mConStr(7, []),
};
export const settingsMint = { mint: (outIx: number) => mConStr0([outIx]) };

// ---------- decoders (from inline datum CBOR) ----------

type J = { constructor?: number | bigint; fields?: J[]; bytes?: string; int?: number | bigint; list?: J[] };

const int = (j: J) => BigInt(j.int as number | bigint);
const num = (j: J) => Number(j.int);
const con = (j: J) => Number(j.constructor);

function addressFromJson(j: J, networkId: 0 | 1): string {
  // serializeAddressObj takes the Plutus JSON address object.
  return serializeAddressObj(j as never, networkId);
}

function payeeFromJson(j: J, networkId: 0 | 1): Payee {
  const [addr, amount, start, period, claimed, end] = j.fields!;
  return {
    address: addressFromJson(addr, networkId),
    amount: int(amount),
    start: num(start),
    period: num(period),
    claimed: int(claimed),
    end: con(end) === 0 ? num(end.fields![0]) : null,
  };
}

export function parsePotDatum(cbor: string, networkId: 0 | 1): PotDatum {
  const j = deserializeDatum<J>(cbor);
  const [team, unit, payees] = j.fields!;
  return {
    team: { members: team.fields![0].list!.map((m) => m.bytes!), threshold: num(team.fields![1]) },
    unit: { policy: unit.fields![0].bytes!, name: unit.fields![1].bytes! },
    payees: payees.list!.map((p) => payeeFromJson(p, networkId)),
  };
}

export function parseSettingsDatum(cbor: string, networkId: 0 | 1): FeeConfig {
  const j = deserializeDatum<J>(cbor);
  const current = j.fields![0];
  return { feeBps: num(current.fields![0]), feeAddress: addressFromJson(current.fields![1], networkId) };
}
