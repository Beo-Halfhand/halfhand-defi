// "Get test money": links out (Cardano testnet faucet for tADA, Moneta for tUSDM), never a faucet of ours.
// It shows signed out, and signed in only when the chain AND the wallet itself both say 0 ADA:
// a failed chain read comes back as 0/0/0 with no error (Mesh's fetchAddressUTxOs returns [] on any
// error), so a funded wallet must never be sent to the faucet when /chain answers 503 or 429 (12-12 M1).
import { expect, test } from "@playwright/test";

import { answerServer, collectErrors, stubWallet } from "./stubs";

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";
const TUSDM = "https://tusdm.moneta.global/";

test("signed out: Get test money links out to the faucet and Moneta, in a new tab, noopener noreferrer", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.goto("/");
  const line = page.getByTestId("test-money");
  await expect(line).toBeVisible();
  await expect(line).toContainText("Get test money");
  await expect(line).toContainText("Preprod");
  const links = line.getByRole("link");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAttribute("href", FAUCET);
  await expect(links.nth(1)).toHaveAttribute("href", TUSDM);
  for (const i of [0, 1]) {
    await expect(links.nth(i)).toHaveAttribute("target", "_blank");
    await expect(links.nth(i)).toHaveAttribute("rel", "noopener noreferrer");
  }
  expect(errors).toEqual([]);
});

test("signed in, empty wallet (chain and wallet both say 0): the line shows", async ({ page }) => {
  await answerServer(page);
  // No coins on chain for any address.
  await page.route("**/chain/addresses/*/utxos*", (r) => r.fulfill({ json: [] }));
  await page.addInitScript(stubWallet, "00");
  await page.goto("/");
  await page.getByRole("button", { name: "Stub wallet" }).click();
  await expect(page.getByTestId("wallet-balance")).toContainText("0 ADA");
  await expect(page.locator(".wallet-row").getByTestId("test-money")).toBeVisible();
});

test("signed in, chain read fails (503) but the wallet holds 1,000 ADA: no Get test money", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  let failed = 0;
  await page.route("**/chain/addresses/*/utxos*", (r) => {
    failed++;
    return r.fulfill({ status: 503, json: { error: "provider unavailable" } });
  });
  await page.addInitScript(stubWallet); // getBalance: 1,000 ADA
  await page.goto("/");
  await page.getByRole("button", { name: "Stub wallet" }).click();
  await expect(page.getByText("Signed in with your wallet")).toBeVisible();
  await expect.poll(() => failed).toBeGreaterThan(0);
  // The balance read has finished (the header shows a number), then give the wallet check time to land.
  await expect(page.getByTestId("wallet-balance")).toContainText("ADA");
  await page.waitForTimeout(750);
  await expect(page.getByTestId("test-money")).toHaveCount(0);
  // The 503 shows up as console errors from the failed fetch; nothing else.
  expect(errors.filter((e) => !/503|Failed to load resource/.test(e))).toEqual([]);
});
