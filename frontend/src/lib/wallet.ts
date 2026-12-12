import { BrowserWallet } from "@meshsdk/core";

import { chainGet } from "./chain";

export type WalletInfo = { id: string; name: string; icon: string };

// Lace is the wallet we've tested by hand; it is listed first. Others that speak CIP-30 still show up, after it.
const PREFERRED = ["lace", "eternl"];

export const INSTALL_LINKS = [{ name: "Lace", url: "https://www.lace.io/" }];

/**
 * One button per wallet. Some wallets put themselves in window.cardano under
 * two keys (1AM showed twice on the sign-in card, hand test 12-11): the same
 * name and icon is the same wallet, so keep the first, preferring a
 * PREFERRED id. Order: PREFERRED first, then as the browser lists them.
 */
export function walletChoices(found: WalletInfo[]): WalletInfo[] {
  const rank = (w: WalletInfo) => {
    const i = PREFERRED.indexOf(w.id);
    return i < 0 ? 99 : i;
  };
  const sorted = found.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.w);
  const seen = new Set<string>();
  return sorted.filter((w) => {
    const k = `${w.name.trim().toLowerCase()}\u0000${w.icon}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function installedWallets(): WalletInfo[] {
  return walletChoices(BrowserWallet.getInstalledWallets().map((w) => ({ id: w.id, name: w.name, icon: w.icon })));
}

export type NetworkVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/** How many of the wallet's transactions the network check looks up. */
export const NETWORK_SAMPLE = 5;
/**
 * Waits before looking again when none of them is found. The provider lists a
 * new coin at an address before it can return the transaction that made it
 * (about 20-30 s on Preprod, 12-12), and a wallet lists its own new coins
 * sooner still.
 */
export const NETWORK_RECHECK_MS = [5_000, 10_000, 15_000];

/**
 * Refuse anything but preprod. CIP-30 only reports 0 (any testnet) or 1
 * (mainnet), so a 0 is checked further: the wallet's transactions must exist
 * on preprod. A preview wallet's history won't be there. One found is enough;
 * only when none of up to NETWORK_SAMPLE is found, after the waits, is the
 * wallet said to be elsewhere. One new coin the provider hadn't caught up with
 * once told the team wallet it was on another network (Preprod bot run 25, 12-12).
 */
export async function checkPreprod(
  wallet: Pick<BrowserWallet, "getNetworkId" | "getUtxos">,
  o: { get?: (path: string) => Promise<unknown>; waits?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<NetworkVerdict> {
  const get = o.get ?? chainGet;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const id = await wallet.getNetworkId();
  if (id === 1)
    return { ok: false, reason: "Your wallet is set to real money (Mainnet). PayDay is in test mode for now: switch your wallet to the Preprod test network, then connect again." };
  if (id !== 0) return { ok: false, reason: "Your wallet is on a network PayDay doesn't know. Switch it to the Preprod test network, then connect again." };

  const waits = o.waits ?? NETWORK_RECHECK_MS;
  for (let round = 0; ; round++) {
    const utxos = await wallet.getUtxos();
    const sample = [...new Set(utxos.map((u) => u.input.txHash))].slice(0, NETWORK_SAMPLE);
    if (sample.length === 0) return { ok: true }; // empty wallet: nothing to compare yet
    for (const hash of sample) if ((await get(`txs/${hash}`)) !== null) return { ok: true };
    if (round >= waits.length)
      return { ok: false, reason: "Your wallet is on a different test network. Switch it to Preprod, then connect again." };
    await sleep(waits[round]);
  }
}

/** ADA, the payroll dollar (pdUSD / USDCx) and USDM, in base units. */
export type Balance = { lovelace: bigint; dollars: bigint; usdm: bigint };

/** Sum what a list of UTxOs holds: ADA, the payroll dollar (`dollarUnit`) and USDM (`usdmUnit`). */
export function sumBalance(utxos: { output: { amount: { unit: string; quantity: string }[] } }[], dollarUnit: string, usdmUnit = ""): Balance {
  let lovelace = 0n;
  let dollars = 0n;
  let usdm = 0n;
  for (const u of utxos)
    for (const a of u.output.amount) {
      if (a.unit === "lovelace") lovelace += BigInt(a.quantity);
      else if (dollarUnit && a.unit === dollarUnit) dollars += BigInt(a.quantity);
      else if (usdmUnit && a.unit === usdmUnit) usdm += BigInt(a.quantity);
    }
  return { lovelace, dollars, usdm };
}

/**
 * The wallet's balance as the chain has it: every address the wallet uses,
 * read from the provider. Not the wallet's own count, which can lag a
 * transaction or count a coin the ledger doesn't have (12-10).
 */
export async function walletBalance(
  wallet: Pick<BrowserWallet, "getChangeAddress" | "getUsedAddresses">,
  fetchAt: (address: string) => Promise<{ output: { amount: { unit: string; quantity: string }[] } }[]>,
  dollarUnit: string,
  usdmUnit = "",
): Promise<Balance> {
  const used = await wallet.getUsedAddresses().catch(() => [] as string[]);
  const addresses = [...new Set([await wallet.getChangeAddress(), ...used])];
  const all = (await Promise.all(addresses.map(fetchAt))).flat();
  return sumBalance(all, dollarUnit, usdmUnit);
}

/** The account each connected wallet showed when the person connected it. */
const connectedAs = new WeakMap<object, string>();
export function rememberAccount(wallet: object, address: string) {
  connectedAs.set(wallet, address);
}

/**
 * Lace and others can switch accounts without telling the site. Before any money
 * action, check the wallet still signs as the account the app shows; if not,
 * stop before anything is built or signed (otherwise it builds from the
 * other account's coins and fails with a raw "are missing" error).
 */
export async function sameAccount(wallet: { getChangeAddress: () => Promise<string> }): Promise<void> {
  const shown = connectedAs.get(wallet);
  if (shown === undefined) return;
  const now = await wallet.getChangeAddress();
  if (now !== shown)
    throw Object.assign(
      new Error(
        `Your wallet switched accounts since you connected (it now signs as ${now.slice(0, 12)}…${now.slice(-4)}). Nothing was sent. Disconnect, then connect again with the account you want.`,
      ),
      { code: "ACCOUNT_SWITCHED" },
    );
}
