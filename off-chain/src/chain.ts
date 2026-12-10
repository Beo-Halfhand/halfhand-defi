// How off-chain reaches the chain: the deploy component's provider choice,
// copied (see the <shared-chain> block). Values are read, never printed.
//
//   preprod  Demeter when DEMETER_API_KEY is set, else Blockfrost when
//            BLOCKFROST_PROJECT_ID is set. Checked to really be preprod.
//   devnet   only when asked for by name (`--network devnet`, or
//            PAYDAY_TEST_DEVNET=1 for the devnet tests); its address is
//            INDEXER_URL, which `just -f devnet/Justfile dev` writes.
//
// The block below must stay identical to deploy/src/chain.ts; chain.test.ts
// fails when they differ.
import { BlockfrostProvider, customNetwork, YaciProvider } from "@meshsdk/core";
import type { NetworkInput } from "@meshsdk/core";

// <shared-chain> From here to </shared-chain> is copied byte for byte into
// off-chain/src/chain.ts (components share no code; a test there checks the
// copy). Change it here, then copy it there.

export type Target = "preprod" | "devnet";
export type ChainProvider = BlockfrostProvider | YaciProvider;

const env = (name: string) => (process.env[name] ?? "").trim();

/** Which provider the environment names, without exposing any value. */
export function providerSource(target: Target): string | null {
  if (target === "devnet") return env("INDEXER_URL") ? "local devnet (INDEXER_URL)" : null;
  if (env("DEMETER_API_KEY")) return "Demeter (DEMETER_API_KEY)";
  if (env("BLOCKFROST_PROJECT_ID")) return "Blockfrost (BLOCKFROST_PROJECT_ID)";
  return null;
}

export function createProvider(target: Target): ChainProvider {
  if (target === "devnet") {
    const url = env("INDEXER_URL");
    if (!url) throw new Error("No devnet: INDEXER_URL is not set. Start one with `just -f devnet/Justfile dev`.");
    const admin = env("YACI_ADMIN_URL");
    return admin ? new YaciProvider(url, admin) : new YaciProvider(url);
  }
  const demeter = env("DEMETER_API_KEY");
  if (demeter) {
    return new BlockfrostProvider(`https://${demeter}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  }
  const blockfrost = env("BLOCKFROST_PROJECT_ID");
  if (blockfrost) return new BlockfrostProvider(blockfrost);
  throw new Error("No preprod provider: set DEMETER_API_KEY or BLOCKFROST_PROJECT_ID in .env.");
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
