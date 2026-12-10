import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { PaydayContract } from "./payday/contract.js";
import type { Deployment } from "./payday/scripts.js";

// Node-only helpers: reading configuration from the environment and wiring up a
// provider + wallet. Importing this in a browser bundle would pull in `node:fs`
// (via dotenv); frontends import the package root ("." → ./contract), which
// already carries the bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is
//     needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → Demeter's Blockfrost-compatible API, which needs
//     DEMETER_API_KEY.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type PaydayEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  /** The signing wallet: a seed phrase (MNEMONIC)… */
  mnemonic: string[];
  /** …or the deployer's cardano-cli key file (PAYDAY_DEPLOY_SKEY), shared with the deploy component. */
  skeyPath?: string;
};

export type EnvResult =
  | { ok: true; env: PaydayEnv }
  | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Connecting to a local devnet (INDEXER_URL set): requires MNEMONIC.
 * Connecting to Demeter (INDEXER_URL absent): requires DEMETER_API_KEY and
 * MNEMONIC. CARDANO_NETWORK is optional (preview | preprod | mainnet;
 * default preprod).
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over Demeter.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey) missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
    provider = {
      kind: "blockfrost",
      url: demeterUrl(network in NETWORK_IDS ? network : "preview", apiKey),
    };
  }

  // A signing wallet is needed in both modes.
  const skeyPath = (process.env.PAYDAY_DEPLOY_SKEY ?? "").trim();
  if (!mnemonicRaw.trim() && !skeyPath) missing.push("MNEMONIC (or PAYDAY_DEPLOY_SKEY)");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim() ? mnemonicRaw.trim().split(/\s+/) : [],
      skeyPath: skeyPath || undefined,
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  // A URL (not a project id) selects Mesh's custom-endpoint mode.
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: PaydayEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

// Where deployments are recorded: off-chain/deployments/<network>.json. Public
// facts only (script hashes, UTxO references, parameters); never keys.
const here = dirname(fileURLToPath(import.meta.url));
export const deploymentPath = (name: string) => resolve(here, "..", "deployments", `${name}.json`);

export function readDeployment(name: string): Deployment | null {
  const p = deploymentPath(name);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf-8")) as Deployment) : null;
}

export function writeDeployment(d: Deployment): string {
  const p = deploymentPath(d.network);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p + ".tmp", JSON.stringify(d, null, 2) + "\n");
  writeFileSync(p, readFileSync(p + ".tmp"));
  return p;
}

/** Read a cardano-cli payment signing key file; only its cborHex is used, never printed. */
function readSigningKey(path: string): string {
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
    : new KeyFileWallet({ ...options, key: { type: "cli", payment: readSigningKey(resolve(here, "..", "..", env.skeyPath!)) } });
  await wallet.init();
  return wallet;
}

/**
 * Wire up a provider (Yaci devnet or Demeter, per the environment), the
 * mnemonic wallet and a PaydayContract for a recorded deployment. The wallet
 * and the contract share one provider object on purpose (see the Justfile).
 */
export async function createPaydayFromEnv(options: { env: PaydayEnv; deployment: Deployment }) {
  const { env, deployment } = options;
  const provider = createProvider(env.provider);
  const wallet = await walletFromEnv(env, provider);
  const contract = new PaydayContract({
    provider,
    network: await resolveNetwork(env, provider),
    networkId: env.networkId,
    wallet,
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
