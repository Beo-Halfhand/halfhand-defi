// The built app loads, renders and runs without a single console error.
//
// Runs against dist/ (see playwright.config.ts), never the dev server: on
// 12-10 dev worked while the production bundle threw "Class extends value
// undefined" at load (a circular CommonJS require reordered by Rollup) and
// rendered an empty #root. Every test here fails on that.
//
// Hermetic: the page's /chain and /faucet calls are answered here, so no
// provider key is used and an outage elsewhere can't fail the build check.
// The stub wallet reads but refuses to sign; nothing is ever sent.
import { expect, test, type Page } from "@playwright/test";

function collectErrors(page: Page): string[] {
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

async function answerServer(page: Page) {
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

async function expectRendered(page: Page, errors: string[]) {
  // The message carries the page's own errors, so a blank page says why.
  await expect(page.locator("#root"), `blank page; errors: ${errors.join(" | ") || "none"}`).not.toBeEmpty();
  await expect(page.getByText("Payday", { exact: true })).toBeVisible();
}

// A CIP-30 wallet that answers reads and refuses to sign. Enterprise preprod address, made-up key.
function stubWallet() {
  const api = {
    getNetworkId: async () => 0,
    getUtxos: async () => [],
    getCollateral: async () => [],
    getBalance: async () => "1a3b9aca00", // 1,000 ADA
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

test("front door renders and every tab opens, with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.goto("/");
  await expectRendered(page, errors);
  await expect(page.getByRole("heading", { name: "Sign in with your wallet" })).toBeVisible();
  await expect(page.getByText("Your wallet is your sign-in").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up payroll" })).toBeVisible();
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByText("Connect the wallet you get paid to")).toBeVisible();
  await page.getByRole("tab", { name: "Payment history" }).click();
  await expect(page.getByText("No payments yet.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("example data (?demo) renders on every tab, with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.goto("/?demo");
  await expectRendered(page, errors);
  await expect(page.getByRole("heading", { name: "Acme Studio payroll" })).toBeVisible();
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByRole("button", { name: "Claim my pay" })).toBeEnabled();
  await page.getByRole("tab", { name: "Payment history" }).click();
  await expect(page.getByText("Mary", { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a wallet signs in: its address in the header, its chain balance, setup prefilled with (you), no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.addInitScript(stubWallet);
  await page.goto("/");
  await expectRendered(page, errors);
  await expect(page.getByText("Your wallet is your sign-in. Connect it above")).toBeVisible();
  await page.getByRole("button", { name: "Stub wallet" }).click();
  await expect(page.getByText("Signed in with your wallet")).toBeVisible();

  // Header: which account is connected, in short form (Lace may not switch it; 12-10).
  const chip = page.getByTestId("header-address");
  await expect(chip).toHaveText(/^addr_test1v.…[a-z0-9]{4}$/);
  const full = (await chip.getAttribute("title"))!;
  expect(full.startsWith("addr_test1v")).toBe(true);
  await expect(page.getByTestId("wallet-balance")).toContainText("1,000 ADA");
  await expect(page.getByText("to switch accounts, remove this site in Lace → Settings → Authorized DApps").first()).toBeVisible();

  // Setup: the approver box starts with you, marked (you).
  await expect(page.locator("textarea")).toHaveValue(full);
  await expect(page.getByTestId("approver-preview")).toHaveText(`${full.slice(0, 12)}…${full.slice(-4)} (you)`);
  await expect(page.getByRole("button", { name: "+ Add me" })).toHaveCount(0);

  // My pay: this wallet isn't on any payroll, said plainly, with how to switch accounts.
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByTestId("not-on-payroll")).toContainText(`This wallet (${full.slice(0, 12)}…${full.slice(-4)}) isn't on any payroll.`);
  await expect(page.locator("section.card").last().getByText("Lace → Settings → Authorized DApps")).toBeVisible();
  expect(errors).toEqual([]);
});
