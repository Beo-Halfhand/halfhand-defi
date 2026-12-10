// The payer as the chain sees it. A browser wallet reports its own idea of its
// UTxOs, and that can include coins the ledger doesn't have: an output already
// spent (the wallet hasn't caught up), or a failed-script "collateral return"
// of a transaction that succeeded, which is never created. Mesh checks scripts
// locally against what the wallet reports, so such a coin passes the build,
// the wallet signs, and the ledger refuses the transaction (BadInputsUTxO), on
// every retry. Payday therefore builds only from UTxOs the provider confirms
// are unspent at their address now.
//
// Only Mesh-format UTxOs (what MeshWallet and BrowserWallet return) are
// checked; a raw CIP-30 api's CBOR strings pass through unchanged.

import type { UTxO } from "@meshsdk/core";

type Ref = { txHash: string; outputIndex: number };
type MeshUtxoLike = { input: Ref; output: { address: string } };

const refKey = (r: Ref) => `${r.txHash}#${r.outputIndex}`;
const isMeshUtxo = (u: unknown): u is MeshUtxoLike =>
  typeof u === "object" && u !== null && typeof (u as MeshUtxoLike).input?.txHash === "string" && typeof (u as MeshUtxoLike).output?.address === "string";

/**
 * Split `utxos` into those the chain has unspent at their address and those it
 * doesn't. Reads each address once. A provider error is thrown: nothing is
 * built from coins that couldn't be checked.
 */
export async function confirmOnChain<T>(
  utxos: readonly T[],
  fetchAt: (address: string) => Promise<UTxO[]>,
): Promise<{ kept: T[]; unconfirmed: string[] }> {
  const addresses = [...new Set(utxos.filter((u): u is T & MeshUtxoLike => isMeshUtxo(u)).map((u) => u.output.address))];
  const live = new Set<string>();
  for (const address of addresses) for (const u of await fetchAt(address)) live.add(refKey(u.input));
  const kept: T[] = [];
  const unconfirmed: string[] = [];
  for (const u of utxos) {
    if (!isMeshUtxo(u) || live.has(refKey(u.input))) kept.push(u);
    else unconfirmed.push(refKey(u.input));
  }
  return { kept, unconfirmed };
}

/**
 * The wallet, unchanged except that `getUtxos` and `getCollateral` answer only
 * with UTxOs the chain confirms. Every other method (signing among them) goes
 * to the wallet itself. `onUnconfirmed` hears the refs left out.
 */
export function onChainPayer<W extends object>(
  wallet: W,
  fetchAt: (address: string) => Promise<UTxO[]>,
  onUnconfirmed?: (refs: string[]) => void,
): W {
  const filtered = (method: (...a: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const answer = await method(...args);
    if (!Array.isArray(answer)) return answer;
    const { kept, unconfirmed } = await confirmOnChain(answer, fetchAt);
    if (unconfirmed.length) onUnconfirmed?.(unconfirmed);
    return kept;
  };
  return new Proxy(wallet, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      const bound = (value as (...a: unknown[]) => unknown).bind(target);
      return prop === "getUtxos" || prop === "getCollateral" ? filtered(bound as (...a: unknown[]) => Promise<unknown>) : bound;
    },
  });
}
