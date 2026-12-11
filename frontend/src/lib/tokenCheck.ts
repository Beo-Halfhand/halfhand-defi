// USDM's decimals are set by its issuer in the token's CIP-68 reference datum,
// which the issuer can change. The app was built with the decimals read from
// the chain (deployments/preprod.usdm.json); before it moves or promises any
// USDM it reads them again, and refuses if they no longer match, so an amount
// typed as $100 can never go out as $10,000 or $1.
import type { Token } from "./tokens";

/** What the provider says the token's on-chain metadata holds (Blockfrost / Demeter `assets/{unit}`). */
type AssetInfo = { onchain_metadata?: { decimals?: unknown } | null; metadata?: { decimals?: unknown } | null } | null;

export type DecimalsCheck = { ok: true; read: number | null } | { ok: false; read: number; expected: number };

/**
 * Compare the token's decimals on chain with the app's. `read: null` means the
 * chain didn't say (the read failed, or the token carries no decimals): the
 * build's own value, itself read from the chain, stands.
 */
export async function checkDecimals(token: Token, get: (path: string) => Promise<unknown>): Promise<DecimalsCheck> {
  if (!token.decimalsOnChain || !token.unit) return { ok: true, read: null };
  let info: AssetInfo;
  try {
    info = (await get(`assets/${token.unit}`)) as AssetInfo;
  } catch {
    return { ok: true, read: null };
  }
  const raw = info?.onchain_metadata?.decimals ?? info?.metadata?.decimals;
  const read = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : null;
  if (read === null) return { ok: true, read: null };
  return read === token.decimals ? { ok: true, read } : { ok: false, read, expected: token.decimals };
}

const seen = new Map<string, Promise<DecimalsCheck>>();

/** Throws a plain message if the chain now gives the token other decimals than the app uses. One read per token per page load. */
export async function assertDecimals(token: Token, get: (path: string) => Promise<unknown>): Promise<void> {
  if (!token.decimalsOnChain) return;
  let p = seen.get(token.unit);
  if (!p) {
    p = checkDecimals(token, get);
    seen.set(token.unit, p);
  }
  const c = await p;
  if (!c.ok) {
    seen.delete(token.unit); // read again next time: the issuer may put it back
    throw new Error(
      `${token.ticker}'s issuer now lists it with ${c.read} decimal places on chain; this app counts ${c.expected}. Amounts would be wrong, so nothing was sent. Pay in another currency until PayDay is updated.`,
    );
  }
}

/** Tests only: forget earlier reads. */
export const forgetDecimalReads = () => seen.clear();
