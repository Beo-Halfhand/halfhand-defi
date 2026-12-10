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
    return { ok: false, reason: "Your wallet is on Mainnet. Payday runs on the Preprod test network only. Switch the wallet to Preprod and reconnect." };
  if (id !== 0) return { ok: false, reason: `Your wallet reports an unknown network (${id}). Switch it to Preprod and reconnect.` };

  const utxos = await wallet.getUtxos();
  const sample = utxos[0]?.input.txHash;
  if (!sample) return { ok: true }; // empty wallet: nothing to compare yet
  const tx = await chainGet(`txs/${sample}`);
  if (tx === null)
    return { ok: false, reason: "Your wallet is on a test network, but not Preprod (Preview, maybe). Switch it to Preprod and reconnect." };
  return { ok: true };
}
