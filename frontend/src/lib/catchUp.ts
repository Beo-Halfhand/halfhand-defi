// A wallet lists the coins it knew at its last sync. PayDay sends each payment
// itself, so right after one the wallet can still list the coins that payment
// spent (Lace does until it syncs; the Preprod bot's stand-in does for 30 s).
// The payer leaves those out (off-chain payer.ts), and if what is left is too
// little, Mesh says the wallet is short: "It has $0.00" when the chain holds
// plenty (Preprod bot, 12-12: runs 4, 11, 14, 24, 29, 30).
//
// So before saying the wallet is short: if coins were left out and the chain
// holds enough at the wallet's addresses beyond the coins the build already
// used (the wallet's kept coins), read the wallet again, a few times, and build
// again. Only the wallet's list is read again; nothing is retried
// at the provider. If the wallet still hasn't caught up, say that, not "short".

/** Waits (ms) before reading the wallet's coins again. About 43 s in all. */
export const CATCH_UP_MS = [3_000, 5_000, 8_000, 12_000, 15_000];

/** What Mesh says is missing (TxBuildError INSUFFICIENT_FUNDS details). */
type Short = { unit?: string; missing?: unknown };

/** A coin as the wallet lists it (Mesh's UTxO, the parts read here). */
export type Coin = { input: { txHash: string; outputIndex: number }; output: { amount: readonly { unit: string; quantity: string }[] } };

/** How much of `unit` the wallet's listed coins hold, leaving out the refs the payer left out: its kept coins. */
function keptOf(coins: readonly Coin[], leftOut: readonly string[], unit: string): bigint {
  const out = new Set(leftOut);
  let total = 0n;
  for (const c of coins) if (!out.has(`${c.input.txHash}#${c.input.outputIndex}`)) for (const a of c.output.amount) if (a.unit === unit) total += BigInt(a.quantity);
  return total;
}

const big = (v: unknown): bigint | null => {
  try {
    return BigInt(v as bigint);
  } catch {
    return null;
  }
};

export function walletBehindError(leftOut: number): Error {
  return Object.assign(
    new Error(
      `Your wallet hasn't caught up with your last payment yet: it still lists ${leftOut === 1 ? "a coin" : `${leftOut} coins`} that payment spent, so PayDay can't pay with ${leftOut === 1 ? "it" : "them"}. Nothing was sent. Wait a minute for your wallet to update, then try again.`,
    ),
    { code: "WALLET_BEHIND" },
  );
}

/**
 * Run `attempt` (which builds a transaction from the wallet's coins). It is
 * handed `leftOut`: call it with the refs the payer left out, and `listed`:
 * call it with the coins the wallet listed. On a short build with coins left
 * out, and only if the chain holds enough at the wallet's addresses beyond the
 * wallet's kept coins (`chainHolds(unit)` minus the kept coins of that unit),
 * wait and run `attempt` again.
 */
export async function withWalletCaughtUp<T>(
  attempt: (leftOut: (refs: string[]) => void, listed: (coins: readonly Coin[]) => void) => Promise<T>,
  chainHolds: (unit: string) => Promise<bigint>,
  o: { waits?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const waits = o.waits ?? CATCH_UP_MS;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let round = 0; ; round++) {
    let left: string[] = [];
    let coins: readonly Coin[] = [];
    try {
      return await attempt(
        (refs) => (left = refs),
        (c) => (coins = c),
      );
    } catch (e) {
      if ((e as { code?: unknown })?.code !== "INSUFFICIENT_FUNDS" || left.length === 0) throw e;
      const d: Short = (e as { details?: Short }).details ?? {};
      // Mesh's "required" counts what the payroll's own input brings too; what's missing is the wallet's part.
      // Mesh's "available" already counts the wallet's kept coins, which the chain holds too (review M2, 12-12). Only what
      // the chain holds beyond them can turn up when the wallet catches up. Less than what's missing: the wallet really
      // is short. Say so now, as before.
      const missing = big(d.missing);
      if (d.unit && missing !== null && (await chainHolds(d.unit)) - keptOf(coins, left, d.unit) < missing) throw e;
      if (round >= waits.length) throw walletBehindError(left.length);
      await sleep(waits[round]);
    }
  }
}
