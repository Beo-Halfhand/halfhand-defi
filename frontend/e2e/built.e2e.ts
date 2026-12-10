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

async function answerServer(page: Page) {
  await page.route("**/chain/**", (r) =>
    new URL(r.request().url()).pathname === "/chain/genesis" ? r.fulfill({ json: { network_magic: 1 } }) : r.fulfill({ json: [] }),
  );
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
    getUsedAddresses: async () => ["60" + "1f".repeat(28)],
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
  await expect(page.getByRole("heading", { name: "Connect your wallet to pay or get paid" })).toBeVisible();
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

test("a wallet connects (address and balance decode in the bundle), with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.addInitScript(stubWallet);
  await page.goto("/");
  await expectRendered(page, errors);
  await page.getByRole("button", { name: "Stub wallet" }).click();
  await expect(page.getByText("Wallet connected")).toBeVisible();
  await expect(page.getByText("Stub wallet · 1,000 ADA")).toBeVisible();
  await page.getByRole("button", { name: "+ Add me" }).click();
  await expect(page.locator("textarea")).toHaveValue(/^addr_test1/);
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByText("You're not on a payroll yet.")).toBeVisible();
  expect(errors).toEqual([]);
});
