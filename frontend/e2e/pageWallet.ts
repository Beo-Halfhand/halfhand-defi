// Shared by the built-app tests: page error collection, and a CIP-30 wallet
// in the page backed by a made-up key and the fake ledger (./ledger.ts).
import type { MeshWallet } from "@meshsdk/core";
import { Address, toTxUnspentOutput } from "@meshsdk/core-cst";
import type { Page } from "@playwright/test";

import { type FakeLedger, toMesh } from "./ledger";

// Any page error or console error fails the test, except the browser's own
// "Failed to load resource: 404" lines, which are counted separately: while a
// transaction is unrecorded, asking the provider for it answers 404.
export function collectErrors(page: Page): { errors: string[]; notFound: string[] } {
  const errors: string[] = [];
  const notFound: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/^Failed to load resource: .* 404/.test(m.text())) errors.push(`console.error: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() === 404) notFound.push(new URL(r.url()).pathname);
  });
  return { errors, notFound };
}

/**
 * A CIP-30 wallet in the page, backed by a key and the fake ledger here.
 * `beforeSign` runs before each signature, like a person still looking at the
 * wallet's popup: a test can hold it there.
 */
export async function connectableWallet(
  page: Page,
  ledger: FakeLedger,
  wallet: MeshWallet,
  address: string,
  opts: { beforeSign?: () => Promise<void>; staleAfterSignMs?: number } = {},
) {
  // `staleAfterSignMs`: after each signature the wallet keeps listing the coins it had before, like Lace
  // until it syncs (the app, not the wallet, sends the payment).
  let stale: { until: number; list: string[] } | null = null;
  const list = () => ledger.at(address).map((u) => toTxUnspentOutput(toMesh(u)).toCbor() as string);
  await page.exposeFunction("ledgerUtxos", () => (stale && Date.now() < stale.until ? stale.list : list()));
  await page.exposeFunction("ledgerSign", async (tx: string) => {
    await opts.beforeSign?.();
    const before = list();
    const witness = await wallet.signTx(tx, true, false);
    if (opts.staleAfterSignMs) stale = { until: Date.now() + opts.staleAfterSignMs, list: before };
    return witness;
  });
  await page.addInitScript((hex: string) => {
    const w = window as unknown as { ledgerUtxos: () => Promise<string[]>; ledgerSign: (tx: string) => Promise<string> };
    const api = {
      getNetworkId: async () => 0,
      getUtxos: () => w.ledgerUtxos(),
      getCollateral: async () => [],
      getBalance: async () => "00",
      getUsedAddresses: async () => [hex],
      getUnusedAddresses: async () => [],
      getChangeAddress: async () => hex,
      getRewardAddresses: async () => [],
      getExtensions: async () => [],
      signTx: (tx: string) => w.ledgerSign(tx),
      signData: async () => Promise.reject({ code: 2, info: "declined" }),
      submitTx: async () => Promise.reject({ code: 2, info: "declined" }),
      experimental: { getCollateral: async () => [] },
    };
    (window as unknown as { cardano: unknown }).cardano = {
      test: { name: "Test wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", apiVersion: "0.1.0", enable: async () => api, isEnabled: async () => true },
    };
  }, Address.fromBech32(address).toBytes());
}

