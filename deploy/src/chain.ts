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

export type PreprodProvider = "demeter";

/**
 * Blockfrost ends Cardano Preprod on 30 December 2026, so PayDay reaches
 * preprod through Demeter only. A Blockfrost key is never used as a fallback:
 * it gets this message instead.
 */
export const BLOCKFROST_PREPROD_CLOSED =
  "Blockfrost ends Cardano Preprod on 30 December 2026, so PayDay no longer uses BLOCKFROST_PROJECT_ID. Set DEMETER_API_KEY (a Demeter Cardano Preprod key, https://demeter.run) in .env.";

/** Demeter's Blockfrost-compatible Cardano Preprod API (its plain host; the key goes in front of it or in a header). */
export const DEMETER_PREPROD_HOST = "cardano-preprod.blockfrost-m1.demeter.run";

/**
 * The preprod provider to use: Demeter, when DEMETER_API_KEY is set. Null when
 * it is not. PAYDAY_PROVIDER may be blank or demeter; blockfrost is refused
 * with BLOCKFROST_PREPROD_CLOSED.
 */
export function preprodProvider(): PreprodProvider | null {
  const asked = env("PAYDAY_PROVIDER").toLowerCase();
  if (asked === "blockfrost") throw new Error(`PAYDAY_PROVIDER is blockfrost: ${BLOCKFROST_PREPROD_CLOSED}`);
  if (asked !== "" && asked !== "demeter") {
    throw new Error("PAYDAY_PROVIDER must be demeter (or blank).");
  }
  return env("DEMETER_API_KEY") ? "demeter" : null;
}

/** The setting a preprod run still needs, by name. */
export function missingPreprodKey(): string {
  if (env("BLOCKFROST_PROJECT_ID")) return `DEMETER_API_KEY (${BLOCKFROST_PREPROD_CLOSED})`;
  return "DEMETER_API_KEY";
}

/** Which provider the environment names, without exposing any value. */
export function providerSource(target: Target): string | null {
  if (target === "devnet") return env("INDEXER_URL") ? "local devnet (INDEXER_URL)" : null;
  return preprodProvider() === "demeter" ? "Demeter (DEMETER_API_KEY)" : null;
}

export function createProvider(target: Target): ChainProvider {
  if (target === "devnet") {
    const url = env("INDEXER_URL");
    if (!url) throw new Error("No devnet: INDEXER_URL is not set. Start one with `just -f devnet/Justfile dev`.");
    const admin = env("YACI_ADMIN_URL");
    return admin ? new YaciProvider(url, admin) : new YaciProvider(url);
  }
  if (preprodProvider() === "demeter") {
    // The key goes in front of Demeter's host name, so it must be one DNS label (never a dot, slash or @).
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,62}$/.test(env("DEMETER_API_KEY"))) {
      throw new Error("DEMETER_API_KEY in .env is not in the shape of a Demeter key (letters, digits, _ or -, 8 to 63 long).");
    }
    return new BlockfrostProvider(`https://${env("DEMETER_API_KEY")}.${DEMETER_PREPROD_HOST}/api/v0`);
  }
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

/**
 * A provider failure in plain words, the key never in it. Mesh throws a JSON
 * string ({ status, … }) for an HTTP answer; a Demeter URL carries the key in
 * its host, so any text is scrubbed of it.
 */
export function providerProblem(e: unknown): string {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : (() => { try { return JSON.stringify(e); } catch { return String(e); } })();
  let status: number | undefined;
  try { status = Number(JSON.parse(text)?.status) || undefined; } catch { /* not Mesh's JSON */ }
  if (status === 401 || status === 403) {
    return `Demeter refused DEMETER_API_KEY (HTTP ${status}). Check the key in .env: it must be a Demeter Cardano Preprod key. Nothing was sent.`;
  }
  if (status === 402 || status === 429) {
    return `Demeter turned the request away (HTTP ${status}): the key's quota or rate limit. Nothing was sent.`;
  }
  // Mesh hides a network failure (DNS, timeout, refused) behind "XMLHttpRequest is not defined" on Node: say what it means.
  if (!status && /XMLHttpRequest/.test(text)) return "Demeter could not be reached (no answer: network, DNS or timeout). Nothing was sent.";
  const key = env("DEMETER_API_KEY");
  const scrubbed = key ? text.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "<DEMETER_API_KEY>") : text;
  return `The chain provider could not be reached${status ? ` (HTTP ${status})` : ""}: ${scrubbed.slice(0, 200)}. Nothing was sent.`;
}

/** Refuse to go on unless the provider really serves preprod (magic 1). */
export async function assertPreprod(provider: ChainProvider): Promise<void> {
  let genesis: { network_magic?: unknown } | undefined;
  try {
    genesis = await provider.get("genesis");
  } catch (e) {
    throw new Error(providerProblem(e));
  }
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
