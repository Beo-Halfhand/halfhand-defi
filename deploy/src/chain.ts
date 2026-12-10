// How the deploy reaches the chain, from the shared ../.env (the project's
// connection seam). Values are read, never printed.
//
// Provider and devnet timing follow the cardano-init template's
// off-chain/src/node.ts (same rules, so both components agree).
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, customNetwork, YaciProvider } from "@meshsdk/core";
import type { NetworkInput } from "@meshsdk/core";

import { projectRoot } from "./payday.js";

/**
 * Load ../.env (or the file named by PAYDAY_ENV_FILE) without overriding
 * anything already in the environment.
 */
export function loadRootEnv(): void {
  const path = (process.env.PAYDAY_ENV_FILE ?? "").trim() || resolve(projectRoot, ".env");
  if (existsSync(path)) loadDotenv({ path, override: false, quiet: true } as never);
}

// <shared-chain> From here to </shared-chain> is copied byte for byte into
// off-chain/src/chain.ts (components share no code; a test there checks the
// copy). Change it here, then copy it there.

export type Target = "preprod" | "devnet";
export type ChainProvider = BlockfrostProvider | YaciProvider;

const env = (name: string) => (process.env[name] ?? "").trim();

export type PreprodProvider = "demeter" | "blockfrost";

/**
 * The preprod provider to use. PAYDAY_PROVIDER (demeter or blockfrost) picks
 * one by name, and then only that one: its key must be set. Unset, Demeter
 * wins when both keys are set. Null when nothing usable is set.
 */
export function preprodProvider(): PreprodProvider | null {
  const asked = env("PAYDAY_PROVIDER").toLowerCase();
  if (asked !== "" && asked !== "demeter" && asked !== "blockfrost") {
    throw new Error("PAYDAY_PROVIDER must be demeter or blockfrost (or blank).");
  }
  if (asked === "demeter") return env("DEMETER_API_KEY") ? "demeter" : null;
  if (asked === "blockfrost") return env("BLOCKFROST_PROJECT_ID") ? "blockfrost" : null;
  if (env("DEMETER_API_KEY")) return "demeter";
  if (env("BLOCKFROST_PROJECT_ID")) return "blockfrost";
  return null;
}

/** The setting a preprod run still needs, by name. */
export function missingPreprodKey(): string {
  const asked = env("PAYDAY_PROVIDER").toLowerCase();
  if (asked === "demeter") return "DEMETER_API_KEY (PAYDAY_PROVIDER is demeter)";
  if (asked === "blockfrost") return "BLOCKFROST_PROJECT_ID (PAYDAY_PROVIDER is blockfrost)";
  return "DEMETER_API_KEY or BLOCKFROST_PROJECT_ID";
}

/** Which provider the environment names, without exposing any value. */
export function providerSource(target: Target): string | null {
  if (target === "devnet") return env("INDEXER_URL") ? "local devnet (INDEXER_URL)" : null;
  const p = preprodProvider();
  if (p === "demeter") return "Demeter (DEMETER_API_KEY)";
  if (p === "blockfrost") return "Blockfrost (BLOCKFROST_PROJECT_ID)";
  return null;
}

export function createProvider(target: Target): ChainProvider {
  if (target === "devnet") {
    const url = env("INDEXER_URL");
    if (!url) throw new Error("No devnet: INDEXER_URL is not set. Start one with `just -f devnet/Justfile dev`.");
    const admin = env("YACI_ADMIN_URL");
    return admin ? new YaciProvider(url, admin) : new YaciProvider(url);
  }
  const p = preprodProvider();
  if (p === "demeter") {
    return new BlockfrostProvider(`https://${env("DEMETER_API_KEY")}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  }
  if (p === "blockfrost") return new BlockfrostProvider(env("BLOCKFROST_PROJECT_ID"));
  throw new Error(`No preprod provider: set ${missingPreprodKey()} in .env.`);
}

/** Preprod by name; a devnet as a custom network with its own slot clock. */
export async function resolveNetwork(target: Target, provider: ChainProvider): Promise<NetworkInput> {
  if (target === "preprod") return "preprod";
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store may serve no genesis: keep 1 s slots.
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

/** Refuse to go on unless the provider really serves preprod (magic 1). */
export async function assertPreprod(provider: ChainProvider): Promise<void> {
  const genesis = await provider.get("genesis");
  if (genesis?.network_magic !== 1) {
    throw new Error(`The provider is not on preprod (network magic ${genesis?.network_magic ?? "unknown"}). Nothing was sent.`);
  }
}

/** Chain time of the latest block, in POSIX ms. */
export async function tipTimeMs(provider: ChainProvider): Promise<number> {
  const block = await provider.get("blocks/latest");
  return Number(block.time) * 1000;
}

/**
 * Wait until a sent transaction is in a block. Mesh's `awaitInclusion()`
 * needs the provider to report whether the scripts passed (Blockfrost's
 * `valid_contract`); Yaci Store doesn't, so on a devnet we watch for the
 * transaction's outputs instead.
 */
export async function waitForTx(
  built: { txHash: string; awaitInclusion: (o?: { timeoutMs?: number }) => Promise<unknown> },
  provider: ChainProvider,
  timeoutMs = 180_000,
): Promise<void> {
  if (!(provider instanceof YaciProvider)) {
    await built.awaitInclusion({ timeoutMs });
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const outs = await provider.fetchUTxOs(built.txHash).catch(() => []);
    if (outs.length > 0) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Transaction ${built.txHash} did not land within ${timeoutMs / 1000}s`);
}

// </shared-chain>
