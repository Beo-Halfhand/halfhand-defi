// Outside review L3: if PayDay's fee couldn't be read, every hold and "Covered"
// number silently used 0.5%. Now the page says so and claims no coverage.
// The built app, a fake ledger (./ledger.ts) and a made-up key; the fee
// settings read answers 500, then (control) reads normally after a reload.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { expect, test } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const DOLLAR = 1_000_000n;
const POT_ID = record.pot.policyId + "ee".repeat(32);

test("fee settings can't be read: the page says so and shows no Covered, Short or amounts to add", async ({ page }) => {
  test.setTimeout(60_000);
  const ledger = new FakeLedger();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const sam = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0); // made up
  // $100 weekly to Sam, a week earned, $50 in the payroll: short when the fee is known.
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
  const settings = `**/chain/addresses/${record.settings.address}/**`;
  await page.route(settings, (r) => r.fulfill({ status: 500, body: "settings read failed (test)" }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Fee Test Payroll" })), POT_ID);

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  const strip = page.getByTestId("strip");
  await expect(strip).toContainText("Fee not read", { timeout: 15_000 });
  await expect(strip).toContainText("Couldn't read PayDay's fee from the chain");
  await expect(strip).not.toContainText("Covered");
  await expect(strip).not.toContainText("Short");
  await expect(page.getByTestId("tile-balance")).toContainText("Fee not read yet");
  await expect(page.locator("#add-funds")).toContainText("Couldn't read PayDay's fee");
  await expect(page.locator("#add-funds .picks")).toHaveCount(0);
  await expect(page.getByText("Waiting for funds", { exact: true })).toBeVisible(); // members' status stays on the safe side (5%)

  // Control: the same payroll once the fee reads says Short, with amounts to add.
  await page.unroute(settings);
  await page.reload();
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(strip).toContainText(/Short \$[0-9,.]+ ✗/, { timeout: 15_000 });
  await expect(page.locator("#add-funds .picks")).toBeVisible();
  expect(ledger.missing).toEqual([]);
});
