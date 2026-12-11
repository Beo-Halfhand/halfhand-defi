// While PayDay's fee isn't known (still being read, or the read failed), the
// Payroll screen must not say whether the balance covers pay: no Covered or
// Short, no amounts to add, no "$X due" (worked out at the 5% cap it would be
// wrong), and no member marked "Waiting for funds". Once the fee is read, all
// of them show. The built app, a fake ledger (./ledger.ts) and a made-up key.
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
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const DOLLAR = 1_000_000n;
const POT_ID = record.pot.policyId + "ee".repeat(32);
const SETTINGS = `**/chain/addresses/${record.settings.address}/**`;

/** $100 weekly to Sam, a week earned, $50 in the payroll: short (and Sam waiting for funds) once the fee is known. */
async function openPayroll(page: Page) {
  const ledger = new FakeLedger();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const sam = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0); // made up
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees: [{ address: sam, amount: 100n * DOLLAR, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "cc".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: (50n * DOLLAR).toString() }, { unit: POT_ID, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "dd".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "50000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Fee Test Payroll" })), POT_ID);
  // Anything that ever says "Waiting for funds", or a "$X due", while the page runs: a flash counts.
  await page.addInitScript(() => {
    const w = window as unknown as { seen: { waiting: boolean; due: boolean } };
    w.seen = { waiting: false, due: false };
    new MutationObserver(() => {
      const text = document.body?.innerText ?? "";
      if (text.includes("Waiting for funds")) w.seen.waiting = true;
      if (/\$[0-9,.]+ due/.test(text)) w.seen.due = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return ledger;
}
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: { waiting: boolean; due: boolean } }).seen);

test("fee settings can't be read: the page says so and claims nothing about coverage", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const ledger = await openPayroll(page);
  await page.route(SETTINGS, (r) => r.fulfill({ status: 500, body: "settings read failed (test)" }));

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  const strip = page.getByTestId("strip");
  await expect(strip).toContainText("Fee not read", { timeout: 15_000 });
  await expect(strip).toContainText("Couldn't read PayDay's fee from the chain");
  await expect(strip).not.toContainText("Covered");
  await expect(strip).not.toContainText("Short");
  await expect(strip).not.toContainText(" due");
  await expect(page.getByTestId("tile-balance")).toContainText("Fee not read yet");
  await expect(page.getByTestId("tile-next")).not.toContainText("$");
  await expect(page.locator("#add-funds")).toContainText("Couldn't read PayDay's fee");
  await expect(page.locator("#add-funds .picks")).toHaveCount(0);
  // Sam's pay is ready; whether the balance covers it isn't known.
  await expect(page.locator(".chip", { hasText: "Ready to collect" })).toBeVisible();
  await expect(page.locator(".chip", { hasText: "Waiting for funds" })).toHaveCount(0);
  expect(await seen(page)).toEqual({ waiting: false, due: false });
  expect(ledger.missing).toEqual([]);
  expect(errors.filter((e) => !/status of 500/.test(e))).toEqual([]);
});

test("while the fee is still being read nothing flashes a coverage claim; once read, Short, the due amount and the chip show", async ({ page }) => {
  test.setTimeout(60_000);
  const ledger = await openPayroll(page);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(SETTINGS, async (r) => {
    await held;
    await r.fallback(); // then the fake ledger answers it
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  const strip = page.getByTestId("strip");
  await expect(strip).toContainText("Checking the fee…", { timeout: 15_000 });
  await expect(page.locator("#add-funds")).toContainText("Reading PayDay's fee…");
  await expect(page.locator(".chip", { hasText: "Ready to collect" })).toBeVisible();
  await page.waitForTimeout(1_500); // the page settles while the read is held
  await expect(strip).not.toContainText(" due");
  await expect(page.getByTestId("tile-next")).not.toContainText("$");
  expect(await seen(page)).toEqual({ waiting: false, due: false });

  release();
  await expect(strip).toContainText(/Short \$[0-9,.]+ ✗/, { timeout: 15_000 });
  await expect(strip).toContainText(/\$100\.50 due/);
  await expect(page.getByTestId("tile-next")).toContainText(/\$100\.50 due/);
  await expect(page.locator(".chip", { hasText: "Waiting for funds" })).toBeVisible();
  await expect(page.locator("#add-funds .picks")).toBeVisible();
  expect(ledger.missing).toEqual([]);
});
