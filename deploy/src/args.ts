// Command line and .env inputs of the deploy, checked before anything is
// built. Kept apart from deploy.ts so they can be unit-tested.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { MeshWallet, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

import type { Target } from "./chain.js";
import { feeAddressProblem } from "./feeAddress.js";
import { MAX_FEE_BPS, MIN_FEE_DELAY_MS, paymentKeyHash } from "./payday.js";

/** Longest notice a fee change can be given. It is a permanent script parameter. */
export const MAX_FEE_DELAY_MS = 30 * MIN_FEE_DELAY_MS;

export type Args = { target: Target; mode: "dry-run" | "submit"; address?: string; again: boolean };

export function parseArgs(argv: string[]): Args {
  let dryRun = false;
  let submit = false;
  const args: Args = { target: "preprod", mode: "dry-run", again: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--network") args.target = argv[++i] as Target;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--submit") submit = true;
    else if (a === "--address") args.address = argv[++i];
    else if (a === "--again") args.again = true;
    else throw new Error(`Unknown option ${a}`);
  }
  // A dry run must never turn into a real send, whatever is added after it.
  if (dryRun && submit) throw new Error("--dry-run and --submit can't be used together.");
  if (submit && args.address) throw new Error("--address is for dry runs; a real run uses the key's address.");
  if (dryRun && args.again) throw new Error("--again is for a real run.");
  args.mode = submit ? "submit" : "dry-run";
  if (args.target !== "preprod" && args.target !== "devnet") {
    throw new Error("--network must be preprod or devnet");
  }
  return args;
}

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? "").trim();

/** Fee settings from .env, refused unless they are sane for a testnet launch. */
export function feeSettings(deployerAddress: string, env: Env = process.env) {
  const bpsText = read(env, "PAYDAY_FEE_BPS");
  const delayText = read(env, "PAYDAY_FEE_DELAY_MS");
  const bps = bpsText === "" ? 50 : Number(bpsText);
  const delay = delayText === "" ? MIN_FEE_DELAY_MS : Number(delayText);
  const feeAddress = read(env, "PAYDAY_FEE_ADDRESS") || deployerAddress;
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > MAX_FEE_BPS) {
    throw new Error(`PAYDAY_FEE_BPS must be a whole number from 0 to ${MAX_FEE_BPS}.`);
  }
  if (!Number.isSafeInteger(delay) || delay < MIN_FEE_DELAY_MS || delay > MAX_FEE_DELAY_MS) {
    throw new Error(`PAYDAY_FEE_DELAY_MS must be a whole number of ms from one day (${MIN_FEE_DELAY_MS}) to 30 days.`);
  }
  if (!feeAddress.startsWith("addr_test1")) {
    throw new Error("The fee address must be a testnet address (addr_test1…).");
  }
  // Refused before anything is built: an address no output can reach would stop every claim that owes a fee.
  const problem = feeAddressProblem(feeAddress, "testnet");
  if (problem) throw new Error(`PAYDAY_FEE_ADDRESS: ${problem}`);
  return { fee: { feeBps: bps, feeAddress }, applyDelayMs: delay };
}

/**
 * The key file's path: absolute, or starting with ~/ (your home folder).
 * A relative path is refused: the deploy and off-chain run from different
 * folders, so it would name a different file in each.
 */
export function keyFilePath(given: string): string {
  const p = given.trim();
  const expanded = p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
  if (!isAbsolute(expanded)) {
    throw new Error("PAYDAY_DEPLOY_SKEY must be an absolute path (or start with ~/), so every command reads the same file.");
  }
  return expanded;
}

/** Read the signing key file. Only its `cborHex` is used; nothing of it is printed. */
export function readSigningKey(given: string): string {
  const path = keyFilePath(given);
  if (!existsSync(path)) throw new Error("PAYDAY_DEPLOY_SKEY does not point at a file.");
  let cborHex: unknown;
  try {
    cborHex = JSON.parse(readFileSync(path, "utf-8")).cborHex;
  } catch {
    throw new Error("PAYDAY_DEPLOY_SKEY is not a cardano-cli signing key file (JSON with cborHex).");
  }
  if (typeof cborHex !== "string" || !/^5820[0-9a-fA-F]{64}$/.test(cborHex)) {
    throw new Error("PAYDAY_DEPLOY_SKEY must be a normal payment signing key (cborHex 5820…).");
  }
  return cborHex;
}

/**
 * The plain (enterprise) testnet address of a payment key: the one
 * `cardano-cli address build --payment-verification-key-file` gives.
 * MeshWallet's `cli` wallet returns a base address with a stake part from no
 * key you hold, so only its payment key hash is used here.
 */
export async function keyAddress(cborHex: string): Promise<string> {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "cli", payment: cborHex } });
  await wallet.init();
  const hash = paymentKeyHash(await wallet.getChangeAddress());
  return serializeAddressObj(pubKeyAddress(hash), 0);
}
