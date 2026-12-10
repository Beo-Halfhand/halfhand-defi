import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, YaciProvider, type NetworkInput } from "@meshsdk/core";

import {
  assertPreprod,
  createProvider as providerFor,
  providerSource,
  resolveNetwork as networkFor,
  type ChainProvider,
  type Target,
} from "./chain.js";
import { PaydayContract } from "./payday/contract.js";
import type { Deployment, LaunchRecord } from "./payday/scripts.js";

export { waitForTx } from "./chain.js";
export type { ChainProvider, Target };

// Node-only helpers: reading configuration from the environment and wiring up a
// provider + wallet. Importing this in a browser bundle would pull in `node:fs`
// (via dotenv); frontends import the package root ("." → ./contract), which
// already carries the bundled blueprint, and build their own BrowserWallet.
//
// The provider choice is the deploy component's (./chain.ts): preprod through
// Demeter (DEMETER_API_KEY) or Blockfrost (BLOCKFROST_PROJECT_ID), and a local
// devnet only when asked for by name. INDEXER_URL alone never selects one.

export type PaydayEnv = {
  /** preprod, or a local devnet when asked for by name. */
  target: Target;
  networkId: 0;
  /** How the chain is reached, by name only (never a key): "Blockfrost", "Demeter", "the local devnet". */
  via: string;
  /** The signing wallet: a seed phrase (MNEMONIC)… */
  mnemonic: string[];
  /** …or the deployer's cardano-cli key file (PAYDAY_DEPLOY_SKEY), shared with the deploy component. */
  skeyPath?: string;
};

export type EnvResult =
  | { ok: true; env: PaydayEnv }
  | { ok: false; missing: string[]; conflict?: string };

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? "").trim();

/**
 * Why a preprod run must not go on, or null. A devnet's INDEXER_URL next to
 * CARDANO_NETWORK=preprod is a conflict: it is refused rather than guessed.
 * Names keys only, never their values.
 */
export function preprodConflict(env: Env = process.env): string | null {
  const network = read(env, "CARDANO_NETWORK");
  if (network && network !== "preprod") {
    return "CARDANO_NETWORK in .env names a network other than preprod. Off-chain runs on preprod, or on a local devnet with --network devnet.";
  }
  if (read(env, "INDEXER_URL")) {
    const which = network ? "CARDANO_NETWORK is preprod" : "The network is preprod (the default)";
    return `${which}, but INDEXER_URL (a local devnet) is also set in .env. Comment out INDEXER_URL to use preprod, or add --network devnet to use the devnet.`;
  }
  return null;
}

/** "Blockfrost (BLOCKFROST_PROJECT_ID)" → "Blockfrost"; the devnet by name. */
const viaName = (target: Target, source: string) =>
  target === "devnet" ? "the local devnet" : source.replace(/ \(.*\)$/, "");

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for the connection, and the gitignored `.env.local` for
 * secrets) without overriding anything already set in `process.env`.
 *
 * `target` is preprod unless the caller asks for a devnet by name. Needs a
 * provider for that target (preprod: DEMETER_API_KEY or BLOCKFROST_PROJECT_ID;
 * devnet: INDEXER_URL) and a signing wallet (MNEMONIC or PAYDAY_DEPLOY_SKEY).
 */
export function loadEnv(
  target: Target = "preprod",
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  if (target !== "preprod" && target !== "devnet") {
    return { ok: false, missing: [], conflict: "The network must be preprod or devnet." };
  }
  if (target === "preprod") {
    const conflict = preprodConflict();
    if (conflict) return { ok: false, missing: [], conflict };
  }

  const missing: string[] = [];
  const source = providerSource(target);
  if (!source) {
    missing.push(
      target === "devnet"
        ? "INDEXER_URL (start a devnet: just -f ../devnet/Justfile dev)"
        : "BLOCKFROST_PROJECT_ID or DEMETER_API_KEY",
    );
  }
  const mnemonicRaw = read(process.env, "MNEMONIC");
  const skeyPath = read(process.env, "PAYDAY_DEPLOY_SKEY");
  if (!mnemonicRaw && !skeyPath) missing.push("MNEMONIC (or PAYDAY_DEPLOY_SKEY)");
  if (missing.length > 0 || !source) return { ok: false, missing };

  return {
    ok: true,
    env: {
      target,
      networkId: 0,
      via: viaName(target, source),
      mnemonic: mnemonicRaw ? mnemonicRaw.split(/\s+/) : [],
      skeyPath: skeyPath || undefined,
    },
  };
}

/** `--network preprod|devnet` anywhere in the arguments; the rest are the command's. */
export function parseTarget(argv: string[]): { target: Target; rest: string[] } {
  const rest: string[] = [];
  let target: Target = "preprod";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--network") {
      const t = argv[++i];
      if (t !== "preprod" && t !== "devnet") throw new Error("--network must be preprod or devnet.");
      target = t;
    } else rest.push(argv[i]);
  }
  return { target, rest };
}

/** The one line every command prints first, e.g. "network: preprod via Blockfrost". */
export const networkLine = (env: Pick<PaydayEnv, "target" | "via">) => `network: ${env.target} via ${env.via}`;

/**
 * The chain provider for the environment's target. On preprod it is checked
 * to really serve preprod (network magic 1) before anything is built.
 */
export async function connect(env: PaydayEnv): Promise<ChainProvider> {
  const provider = providerFor(env.target);
  if (env.target === "preprod") await assertPreprod(provider);
  return provider;
}

/** The network to build for: preprod by name, a devnet with its own slot clock. */
export function resolveNetwork(env: Pick<PaydayEnv, "target">, provider: ChainProvider): Promise<NetworkInput> {
  return networkFor(env.target, provider);
}

// The launch record the deploy component writes: ../deployments/<network>.json
// at the project root. Public facts only (script hashes, addresses, UTxO
// references, the fee); never keys. Off-chain only reads it.
const here = dirname(fileURLToPath(import.meta.url));
export const launchRecordPath = (target: Target) => resolve(here, "..", "..", "deployments", `${target}.json`);

export function readLaunchRecord(target: Target): LaunchRecord | null {
  const p = launchRecordPath(target);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf-8")) as LaunchRecord) : null;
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

/** Read a cardano-cli payment signing key file; only its cborHex is used, never printed. */
function readSigningKey(given: string): string {
  const path = keyFilePath(given);
  if (!existsSync(path)) throw new Error("PAYDAY_DEPLOY_SKEY does not point at a file.");
  const cborHex = (JSON.parse(readFileSync(path, "utf-8")) as { cborHex?: unknown }).cborHex;
  if (typeof cborHex !== "string" || !/^5820[0-9a-fA-F]{64}$/.test(cborHex))
    throw new Error("PAYDAY_DEPLOY_SKEY must be a cardano-cli payment signing key (cborHex 5820…).");
  return cborHex;
}

type AddressType = "payment" | "enterprise";

/**
 * A wallet for a cardano-cli payment key. Its address is the plain
 * (enterprise) one `cardano-cli address build --payment-verification-key-file`
 * gives. MeshWallet's own `cli` wallet uses a base address whose stake part
 * comes from no key anyone holds, so funds sent to the key's real address
 * look missing. Every method that picks an address defaults to the plain one.
 */
export class KeyFileWallet extends MeshWallet {
  override getChangeAddress(addressType: AddressType = "enterprise") { return super.getChangeAddress(addressType); }
  override getChangeAddressHex(addressType: AddressType = "enterprise") { return super.getChangeAddressHex(addressType); }
  override getCollateral(addressType: AddressType = "enterprise") { return super.getCollateral(addressType); }
  override getCollateralHex(addressType: AddressType = "enterprise") { return super.getCollateralHex(addressType); }
  override getCollateralUnspentOutput(addressType: AddressType = "enterprise"): ReturnType<MeshWallet["getCollateralUnspentOutput"]> { return super.getCollateralUnspentOutput(addressType); }
  override getUsedUTxOs(addressType: AddressType = "enterprise"): ReturnType<MeshWallet["getUsedUTxOs"]> { return super.getUsedUTxOs(addressType); }
  override getUtxos(addressType: AddressType = "enterprise") { return super.getUtxos(addressType); }
  override getUtxosHex(addressType: AddressType = "enterprise") { return super.getUtxosHex(addressType); }
  override getUsedAddress(addressType: AddressType = "enterprise"): ReturnType<MeshWallet["getUsedAddress"]> { return super.getUsedAddress(addressType); }
  override getUnspentOutputs(addressType: AddressType = "enterprise"): ReturnType<MeshWallet["getUnspentOutputs"]> { return super.getUnspentOutputs(addressType); }
}

/**
 * The env's signing wallet on its provider: a seed phrase (its normal base
 * address), else the deployer key file (its plain cardano-cli address).
 */
export async function walletFromEnv(env: PaydayEnv, provider: ChainProvider): Promise<MeshWallet> {
  const options = { networkId: env.networkId, fetcher: provider, submitter: provider };
  const wallet = env.mnemonic.length
    ? new MeshWallet({ ...options, key: { type: "mnemonic", words: env.mnemonic } })
    : new KeyFileWallet({ ...options, key: { type: "cli", payment: readSigningKey(env.skeyPath!) } });
  await wallet.init();
  return wallet;
}

/**
 * Wire up a provider (per the environment), the signing wallet and a
 * PaydayContract for the deploy component's launch record (or a deployment
 * this code made itself, as the devnet tests do). The wallet and the contract
 * share one provider object on purpose (see the Justfile).
 */
export async function createPaydayFromEnv(options: { env: PaydayEnv; record?: LaunchRecord; deployment?: Deployment }) {
  const { env, record, deployment } = options;
  const provider = await connect(env);
  const wallet = await walletFromEnv(env, provider);
  const contract = new PaydayContract({
    provider,
    network: await resolveNetwork(env, provider),
    networkId: env.networkId,
    wallet,
    record,
    deployment,
  });
  return { contract, wallet, provider };
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Demeter (use a pre-funded wallet
 * there). Requires YACI_ADMIN_URL to have been published to ../.env by the
 * devnet's `just dev`.
 *
 * `ada` is the amount in **ADA** (Yaci's topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
