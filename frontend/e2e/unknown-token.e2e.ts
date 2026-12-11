// A payroll in a token the app doesn't know (anyone can make one with the
// library, in any test token): the Payroll screen still works. Its amounts
// are whole units (the app knows no decimals for it), Add funds shows, and a
// "how much" pick fills the box with exactly that amount. The built app, a
// fake ledger (./ledger.ts) and a key made up for this run.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { expect, test } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const DAY = 86_400_000;
const POT_ID = record.pot.policyId + "0f".repeat(32);
const OTHER = { policy: "ab".repeat(28), name: "4f54484552" }; // made up: "OTHER"

test("a payroll in a token the app doesn't know: the screen works and a pick fills the right amount", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const ledger = new FakeLedger();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const sam = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0); // made up
  // 1,000 units a week to Sam, a week earned, 400 in the payroll.
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: OTHER,
    payees: [{ address: sam, amount: 1_000n, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "e1".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: OTHER.policy + OTHER.name, quantity: "400" }, { unit: POT_ID, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "e2".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "50000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Other Token Payroll" })), POT_ID);

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("400 units", { timeout: 15_000 });
  const funds = page.locator("#add-funds");
  await expect(funds).toBeVisible();
  const pick = funds.locator(".picks button").first();
  await expect(pick).toBeVisible();
  // "What's ready now: 6xx units": the box gets that number, a whole number.
  const shown = (await pick.innerText()).match(/: ([0-9,]+) units$/)![1].replace(/,/g, "");
  await pick.click();
  await expect(funds.locator("input")).toHaveValue(shown);
  expect(Number(shown)).toBeGreaterThan(600); // 1,000 owed plus the fee, less the 400 there
  await expect(funds.getByText("units", { exact: true })).toBeVisible();
  // Typing in the box works too (no crash on a token with no decimals); a fraction is refused.
  await funds.locator("input").fill("12.5");
  await funds.getByRole("button", { name: /add funds/i }).click();
  await expect(funds.locator(".field-error")).toBeVisible();
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});
