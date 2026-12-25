// A payroll that pays in USDM (Moneta's dollar; tUSDM on Preprod), in the
// built app against a fake ledger (./ledger.ts) and a key made up for this run.
// - Set up offers tUSDM first (the default), then pdUSD and tADA.
// - A USDM payroll shows dollars at the token's own decimals, named tUSDM so it
//   can't be mistaken for a pdUSD one, and a pick fills the exact amount.
// - Add funds sends the typed dollars in USDM's base units.
// - If the chain says USDM's decimals changed, Add funds refuses before signing.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const usdm = JSON.parse(readFileSync(join(root, "deployments/preprod.usdm.json"), "utf8"));
const DAY = 86_400_000;
const POT_ID = record.pot.policyId + "0e".repeat(32);
const $ = (cents: number) => (BigInt(cents) * 10n ** BigInt(usdm.decimals)) / 100n;

async function usdmPayroll(page: Page, chainDecimals: number) {
  const ledger = new FakeLedger();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const kim = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0); // made up
  // $100 a week to Kim Park, a week earned; $40 in the payroll.
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: usdm.policyId, name: usdm.assetNameHex },
    payees: [{ address: kim, amount: $(10_000), start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "e3".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: usdm.unit, quantity: String($(4_000)) }, { unit: POT_ID, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "e4".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "50000000" }, { unit: usdm.unit, quantity: String($(50_000)) }], inline_datum: null });
  await ledger.serve(page);
  // What the provider says USDM's on-chain metadata holds (registered after the ledger, so it answers first).
  let decimalReads = 0;
  await page.route(`**/chain/assets/${usdm.unit}`, (r) => {
    decimalReads++;
    return r.fulfill({ json: { asset: usdm.unit, onchain_metadata: { name: "USDM Stablecoin", ticker: "tUSDM", decimals: chainDecimals }, onchain_metadata_standard: "CIP68v1" } });
  });
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  let signs = 0;
  await connectableWallet(page, ledger, wallet, me, { beforeSign: async () => void signs++ });
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Lakeside Café" })), POT_ID);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  return { ledger, signs: () => signs, decimalReads: () => decimalReads };
}

test("a USDM payroll: dollars at USDM's decimals, named tUSDM, and Add funds sends the typed amount", async ({ page }) => {
  test.setTimeout(90_000);
  const { errors } = collectErrors(page);
  const { ledger, signs, decimalReads } = await usdmPayroll(page, usdm.decimals);

  const balance = page.getByTestId("tile-balance");
  await expect(balance.locator(".tile-value")).toHaveText("$40.00", { timeout: 15_000 });
  await expect(balance).toContainText("Balance (tUSDM)");
  await expect(page.getByTestId("wallet-balance")).toContainText("$500.00 tUSDM");

  // "What's ready now": $100 owed + the 0.5% fee, less the $40 there = $60.50.
  const funds = page.locator("#add-funds");
  const pick = funds.locator(".picks button").first();
  await expect(pick).toContainText("$60.50");
  await pick.click();
  await expect(funds.locator("input")).toHaveValue("60.50");

  await funds.locator("input").fill("25.10");
  await funds.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
  await expect(balance.locator(".tile-value")).toHaveText("$65.10", { timeout: 30_000 });
  expect(signs()).toBe(1);
  expect(decimalReads()).toBe(1);
  // On the ledger: the payroll holds exactly $65.10 in USDM base units.
  const pot = ledger.at(record.pot.address).find((u) => u.amount.some((a) => a.unit === POT_ID))!;
  expect(pot.amount.find((a) => a.unit === usdm.unit)?.quantity).toBe(String($(6_510)));
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("USDM's decimals changed on chain: Add funds refuses before anything is signed", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await usdmPayroll(page, usdm.decimals + 2);
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$40.00", { timeout: 15_000 });
  const funds = page.locator("#add-funds");
  await funds.locator("input").fill("25");
  await funds.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
  await expect(funds).toContainText(`tUSDM's issuer now lists it with ${usdm.decimals + 2} decimal places on chain; this app counts ${usdm.decimals}.`);
  expect(signs()).toBe(0);
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$40.00");
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("Set up offers tUSDM first, already picked, then pdUSD and tADA", async ({ page }) => {
  await page.route("**/chain/**", (r) => r.fulfill({ status: 404, json: {} }));
  await page.goto("/?demo=1");
  await page.getByRole("button", { name: /new payroll|set up payroll/i }).first().click();
  const choices = page.locator('input[name="token"]');
  await expect(choices).toHaveCount(3);
  await expect(page.getByText("US dollars (pdUSD, PayDay demo dollar)")).toBeVisible();
  await expect(page.getByText("US dollars (tUSDM)")).toBeVisible();
  await expect(page.getByText(/Moneta's USDM on Preprod/)).toBeVisible();
  await expect(choices.first()).toBeChecked();
  await expect(page.locator(".choice-opt").first()).toContainText("tUSDM");
});
