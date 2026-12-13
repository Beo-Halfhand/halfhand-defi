// What the live Preprod bot met on 12-12, in the built app with a fake ledger
// (./ledger.ts) and a key made up for each test:
//
//  - after a Collect, a refused read (the provider's rate limit) must not read
//    as "fee settings weren't found", and My pay must not offer the pay it
//    just paid out: Collect stays off until the figures are read again
//    (runs 19, 22, 27);
//  - right after a payment the wallet can still list the coins it spent: the
//    next payment waits for the wallet to catch up instead of saying the
//    wallet has $0.00 (runs 4, 11, 14, 24, 29, 30).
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
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const DOLLAR = 1_000_000n;
const SETTINGS = `**/chain/addresses/${record.settings.address}/**`;

test("a refused read after Collect: the network is busy, not 'not found', and Collect stays off over the old figures", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  const ledger = new FakeLedger(3_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const potId = record.pot.policyId + "a1".repeat(32);
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees: [{ address: me, amount: 100n * DOLLAR, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "a2".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: (300n * DOLLAR).toString() }, { unit: potId, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "a3".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Busy Day Payroll" })), potId);

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet", exact: true }).click();
  await page.getByRole("tab", { name: "My pay" }).click();
  const collect = page.getByRole("button", { name: "Collect my pay" });
  await expect(page.locator(".ready strong")).toHaveText("$100.00", { timeout: 15_000 });
  await collect.click();

  // Sent. From here the provider turns away reads of PayDay's fee settings (HTTP 429), as Demeter did all night.
  await expect.poll(() => ledger.submitted.length, { timeout: 30_000 }).toBe(1);
  await page.route(SETTINGS, (r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status_code: 429, error: "Project Over Limit", message: "Usage is over limit." }) }));

  await expect(page.getByText("Paid. The money is in your wallet")).toBeVisible({ timeout: 60_000 });
  const stale = page.getByTestId("pay-stale");
  await expect(stale).toContainText("The network is busy", { timeout: 30_000 });
  await expect(stale).toContainText("Collect is off until they're read again");
  await expect(page.getByText(/weren't found|wasn't found/)).toHaveCount(0);
  // The old figures stay on screen, but the pay they show was just paid out: no second Collect from them.
  await expect(collect).toBeDisabled();

  // The provider answers again: Read again shows what's left.
  await page.unroute(SETTINGS);
  await stale.getByRole("button", { name: "Read again" }).click();
  await expect(page.locator(".ready strong")).toHaveText("$0.00", { timeout: 30_000 });
  await expect(stale).toHaveCount(0);
  await expect(collect).toBeDisabled(); // nothing ready
  expect(ledger.submitted).toHaveLength(1);
  expect(errors.filter((e) => !/429|Too Many Requests/.test(e))).toEqual([]);
});

test("the wallet still lists the coins the last payment spent: the next payment waits for it, no '$0.00'", async ({ page }) => {
  test.setTimeout(150_000);
  const { errors } = collectErrors(page);
  const ledger = new FakeLedger(3_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const sam = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0); // made up
  const potId = record.pot.policyId + "b1".repeat(32);
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees: [{ address: sam, amount: 20n * DOLLAR, start: Date.now() + DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "b2".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: (50n * DOLLAR).toString() }, { unit: potId, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  // One coin with all the team's money: the first payment spends it, and its change is a new coin.
  ledger.add({ address: me, tx_hash: "b3".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "60000000" }, { unit: pdusd.unit, quantity: (100n * DOLLAR).toString() }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  // After each signature the wallet lists its old coins for 20 s.
  await connectableWallet(page, ledger, wallet, me, { staleAfterSignMs: 20_000 });
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Catch Up Payroll" })), potId);

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet", exact: true }).click();
  const card = page.locator("#add-funds");
  const add = card.getByRole("button", { name: /^Add (funds|pdUSD)$/ });
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$50.00", { timeout: 15_000 });

  await card.getByRole("textbox", { name: /^Amount/ }).fill("10");
  await add.click();
  await expect(card.locator(".notice-ok")).toContainText("Funds added.", { timeout: 60_000 });
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$60.00", { timeout: 30_000 });

  // At once, while the wallet still lists the coin the first payment spent.
  await card.getByRole("textbox", { name: /^Amount/ }).fill("5");
  await expect(add).toBeEnabled({ timeout: 30_000 });
  await add.click();
  await expect(card.locator(".notice-ok")).toContainText("Funds added.", { timeout: 90_000 });
  await expect(page.getByText(/It has \$0\.00|doesn't have enough/)).toHaveCount(0);
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$65.00", { timeout: 30_000 });
  expect(ledger.submitted).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("the first read of the payrolls is turned away: each screen offers Read again, and Set up stays hidden meanwhile", async ({ page }) => {
  // Review L3 (12-12): a 429 on the first load left My pay with an error and no way to read again until a reload, and
  // the team screen showed the error above the Set up form, inviting a second payroll while the first couldn't be read.
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  const ledger = new FakeLedger(3_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const potId = record.pot.policyId + "c1".repeat(32);
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees: [{ address: me, amount: 100n * DOLLAR, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "c2".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: (300n * DOLLAR).toString() }, { unit: potId, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "c3".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "First Read Payroll" })), potId);
  // From the first load, the provider turns away every read of the payrolls (HTTP 429).
  const POTS = `**/chain/addresses/${record.pot.address}/**`;
  await page.route(POTS, (r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status_code: 429, error: "Project Over Limit", message: "Usage is over limit." }) }));

  await page.goto("/#payroll");
  await page.getByRole("button", { name: "Test wallet", exact: true }).click();
  const teamErr = page.locator(".notice-error", { hasText: "The network is busy" });
  await expect(teamErr).toContainText("The network is busy", { timeout: 30_000 });
  await expect(teamErr.getByRole("button", { name: "Read again" })).toBeVisible();
  await expect(page.locator("#set-up")).toBeHidden();

  await page.getByRole("tab", { name: "My pay" }).click();
  const payErr = page.locator(".notice-error", { hasText: "The network is busy" });
  await expect(payErr).toContainText("The network is busy", { timeout: 30_000 });
  await expect(page.getByTestId("not-on-payroll")).toHaveCount(0);

  // The provider answers again: Read again on each screen reads them.
  await page.unroute(POTS);
  await payErr.getByRole("button", { name: "Read again" }).click();
  await expect(page.locator(".ready strong")).toHaveText("$100.00", { timeout: 30_000 });
  await expect(payErr).toHaveCount(0);

  await page.getByRole("tab", { name: "Payroll" }).click();
  await teamErr.getByRole("button", { name: "Read again" }).click();
  await expect(page.getByTestId("payroll-title")).toHaveText("First Read Payroll", { timeout: 30_000 });
  await expect(teamErr).toHaveCount(0);
  expect(ledger.submitted).toHaveLength(0);
  expect(errors.filter((e) => !/429|Too Many Requests/.test(e))).toEqual([]);
});

test("a Set up form filled in before signing in survives a turned-away first read and Read again (review P-L3a)", async ({ page }) => {
  // M5 delta review M1 (12-12): while the first read was turned away the Set up form was unmounted, so what was typed
  // before signing in was gone when Read again brought the form back. It is now hidden, not unmounted.
  test.setTimeout(90_000);
  const { errors } = collectErrors(page);
  const ledger = new FakeLedger(1_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  ledger.add({ address: me, tx_hash: "d3".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  const POTS = `**/chain/addresses/${record.pot.address}/**`;
  const form = page.locator("#set-up");
  const teamName = form.getByRole("textbox", { name: /^Team name/ });

  await page.goto("/#payroll");
  await teamName.fill("Fernway Studio");
  await page.route(POTS, (r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ status_code: 429, error: "Project Over Limit", message: "Usage is over limit." }) }));
  await page.getByRole("button", { name: "Test wallet", exact: true }).click();
  const err = page.locator(".notice-error", { hasText: "The network is busy" });
  await expect(err).toBeVisible({ timeout: 30_000 });
  await expect(form).toBeHidden();

  await page.unroute(POTS);
  await err.getByRole("button", { name: "Read again" }).click();
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(teamName).toHaveValue("Fernway Studio");
  await expect(err).toHaveCount(0);
  expect(ledger.submitted).toHaveLength(0);
  expect(errors.filter((e) => !/429|Too Many Requests/.test(e))).toEqual([]);
});
