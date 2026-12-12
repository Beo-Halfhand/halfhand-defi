// Shared by the built-app tests: console-error capture, the page's /chain and
// /faucet answered in the page (no provider key used), and a CIP-30 stub
// wallet that reads but refuses to sign.
import type { Page } from "@playwright/test";

export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

// The stub wallet's address (enterprise, preprod, made-up key) and its one coin on "chain".
const STUB_HEX = "60" + "1f".repeat(28);
const STUB_UTXO = {
  tx_hash: "cc".repeat(32), tx_index: 0, output_index: 0, amount: [{ unit: "lovelace", quantity: "1000000000" }],
  block: "00".repeat(32), data_hash: null, inline_datum: null, reference_script_hash: null,
};

export async function answerServer(page: Page) {
  await page.route("**/chain/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/chain/genesis") return r.fulfill({ json: { network_magic: 1 } });
    // The stub's address, on chain: 1,000 ADA (the header reads the chain, not the wallet).
    const m = path.match(/^\/chain\/addresses\/(addr_test1v[^/]+)\/utxos$/);
    if (m && new URL(r.request().url()).searchParams.get("page") === "1") return r.fulfill({ json: [{ ...STUB_UTXO, address: m[1] }] });
    return r.fulfill({ json: [] });
  });
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
}

// A CIP-30 wallet that answers reads and refuses to sign. Enterprise preprod address, made-up key.
// `balance` is the CBOR the wallet's getBalance answers: 1,000 ADA unless a test passes another ("00" = 0 ADA).
export function stubWallet(balance?: string) {
  const api = {
    getNetworkId: async () => 0,
    getUtxos: async () => [],
    getCollateral: async () => [],
    getBalance: async () => balance ?? "1a3b9aca00", // 1,000 ADA
    getUsedAddresses: async () => ["60" + "1f".repeat(28)], // STUB_HEX (init scripts can't see module scope)
    getUnusedAddresses: async () => [],
    getChangeAddress: async () => "60" + "1f".repeat(28),
    getRewardAddresses: async () => [],
    getExtensions: async () => [],
    signTx: async () => Promise.reject({ code: 2, info: "user declined" }),
    signData: async () => Promise.reject({ code: 2, info: "user declined" }),
    submitTx: async () => Promise.reject({ code: 2, info: "user declined" }),
    experimental: { getCollateral: async () => [] },
  };
  (window as unknown as { cardano: unknown }).cardano = {
    stub: { name: "Stub wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", apiVersion: "0.1.0", enable: async () => api, isEnabled: async () => true },
  };
}
