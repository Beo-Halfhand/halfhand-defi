import { BrowserWallet } from "@meshsdk/core";

import { chainGet } from "./chain";

export type WalletInfo = { id: string; name: string; icon: string };

// Wallets we've tested. Others that speak CIP-30 still show up, listed after these.
const PREFERRED = ["lace", "eternl"];

export const INSTALL_LINKS = [
  { name: "Lace", url: "https://www.lace.io/" },
  { name: "Eternl", url: "https://eternl.io/" },
];

export function installedWallets(): WalletInfo[] {
  const list = BrowserWallet.getInstalledWallets().map((w) => ({ id: w.id, name: w.name, icon: w.icon }));
  return list.sort((a, b) => {
    const ia = PREFERRED.indexOf(a.id), ib = PREFERRED.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

export type NetworkVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Refuse anything but preprod. CIP-30 only reports 0 (any testnet) or 1
 * (mainnet), so a 0 is checked further: one of the wallet's transactions must
 * exist on preprod. A preview wallet's history won't be there.
 */
export async function checkPreprod(wallet: BrowserWallet): Promise<NetworkVerdict> {
  const id = await wallet.getNetworkId();
  if (id === 1)
    return { ok: false, reason: "Your wallet is set to real money (Mainnet). PayDay is in test mode for now: switch your wallet to the Preprod test network, then connect again." };
  if (id !== 0) return { ok: false, reason: "Your wallet is on a network PayDay doesn't know. Switch it to the Preprod test network, then connect again." };

  const utxos = await wallet.getUtxos();
  const sample = utxos[0]?.input.txHash;
  if (!sample) return { ok: true }; // empty wallet: nothing to compare yet
  const tx = await chainGet(`txs/${sample}`);
  if (tx === null)
    return { ok: false, reason: "Your wallet is on a different test network. Switch it to Preprod, then connect again." };
  return { ok: true };
}

export type Balance = { lovelace: bigint; dollars: bigint };

/** Sum what a list of UTxOs holds: ADA, and the payroll dollar (`dollarUnit`). */
export function sumBalance(utxos: { output: { amount: { unit: string; quantity: string }[] } }[], dollarUnit: string): Balance {
  let lovelace = 0n;
  let dollars = 0n;
  for (const u of utxos)
    for (const a of u.output.amount) {
      if (a.unit === "lovelace") lovelace += BigInt(a.quantity);
      else if (dollarUnit && a.unit === dollarUnit) dollars += BigInt(a.quantity);
    }
  return { lovelace, dollars };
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
): Promise<Balance> {
  const used = await wallet.getUsedAddresses().catch(() => [] as string[]);
  const addresses = [...new Set([await wallet.getChangeAddress(), ...used])];
  const all = (await Promise.all(addresses.map(fetchAt))).flat();
  return sumBalance(all, dollarUnit);
}
