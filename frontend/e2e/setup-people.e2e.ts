// Set up a payroll from a spreadsheet, in the built app against a fake ledger
// (./ledger.ts) and a key made up for this run.
//
// Playtest 12-11 ("Demo A"): the money picked was tUSDM, the 5-row file had one
// row in pdUSD ("8 pdUSD"), the import was refused, and Create still went
// ahead: the payroll landed on Preprod with nobody on it. Now:
// - a refused import holds Create until it's fixed or cleared, and its message
//   names the money the row is in;
// - before signing, the form lists who will be added; after, the payroll says
//   how many people are on it, as read back from the chain;
// - a row keeps the money its spreadsheet named, so switching money after an
//   import can't quietly turn pdUSD into tUSDM;
// - New payroll starts at pdUSD, whatever the open payroll pays in.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, deserializeDatum, MeshWallet, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { potDatumData } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;

/** A made-up test-network address per number. */
const someone = (i: number) => serializeAddressObj(pubKeyAddress(i.toString(16).padStart(2, "0").repeat(28)), 0);
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const NAMES = ["Ana Ruiz", "Ben Okafor", "Rosa Diaz", "Kai Brooks", "Lee Tran"];
/** Like the playtest file: five rows, one amount naming pdUSD. */
const DEMO_CSV = [
  "name,wallet address,amount,how often,start date",
  `Ana Ruiz,${someone(0x11)},10,weekly,${ymd(Date.now() - 14 * DAY)}`,
  `Ben Okafor,${someone(0x12)},12.50,every two weeks,${ymd(Date.now() - 21 * DAY)}`,
  `Rosa Diaz,${someone(0x13)},20,monthly,${ymd(Date.now() - 10 * DAY)}`,
  `Kai Brooks,${someone(0x14)},8 pdUSD,bi-weekly,${ymd(Date.now())}`,
  `Lee Tran,${someone(0x15)},15,weekly,${ymd(Date.now() + 3 * DAY)}`,
].join("\n");

async function signedIn(page: Page, opts: { pdusdPayroll?: string } = {}) {
  const ledger = new FakeLedger(1_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  ledger.add({ address: me, tx_hash: "c1".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  if (opts.pdusdPayroll) {
    ledger.add({
      address: record.pot.address,
      tx_hash: "e7".repeat(32),
      output_index: 0,
      amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: opts.pdusdPayroll, quantity: "1" }],
      inline_datum: serializeData(potDatumData({ team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 }, unit: { policy: pdusd.policyId, name: pdusd.assetNameHex }, payees: [] })),
    });
  }
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  let signs = 0;
  await connectableWallet(page, ledger, wallet, me, { beforeSign: async () => void signs++ });
  if (opts.pdusdPayroll) await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Lakeside Café" })), opts.pdusdPayroll);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  return { ledger, signs: () => signs };
}

const form = (page: Page) => page.locator("#set-up");
const money = (page: Page, label: RegExp) => form(page).locator("label.choice-opt").filter({ hasText: label });
async function importFile(page: Page) {
  const box = form(page).getByTestId("import");
  if (!(await box.evaluate((d) => (d as HTMLDetailsElement).open))) await box.getByText("Import from a spreadsheet").click();
  await box.getByTestId("import-file").setInputFiles({ name: "payday-demo-team.csv", mimeType: "text/csv", buffer: Buffer.from(DEMO_CSV) });
  await expect(box.locator(".notice-ok, .notice-error").first()).toBeVisible({ timeout: 10_000 });
  return box;
}
/** The payee count and money of the newest payroll on the fake ledger. */
function newestPot(ledger: FakeLedger) {
  const pots = ledger.at(record.pot.address).filter((u) => u.inline_datum);
  const d = deserializeDatum(pots[pots.length - 1].inline_datum!) as { fields: [unknown, { fields: { bytes: string }[] }, { list: unknown[] }] };
  return { payees: d.fields[2].list.length, unit: d.fields[1].fields[0].bytes + d.fields[1].fields[1].bytes };
}

test("Demo A: a refused import holds Create; then 5 listed before signing, 5 on chain after", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  await expect(form(page).getByTestId("approver-preview")).toBeVisible({ timeout: 15_000 });
  await form(page).getByRole("textbox", { name: /^Team name/ }).fill("Demo A");

  // tUSDM picked, the file has a pdUSD row: refused, and the message says why in money terms.
  await money(page, /US dollars \(tUSDM\)/).click();
  const box = await importFile(page);
  await expect(box.locator(".notice-error")).toContainText('Row 5 (Kai Brooks): "8 pdUSD" is in pdUSD, but this payroll pays in tUSDM.');

  // Create is held: nothing to sign, nothing sent, and it says what to do.
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  await expect(form(page).getByTestId("import-held")).toContainText("Your spreadsheet wasn't imported");
  await page.waitForTimeout(1_500);
  expect(signs()).toBe(0);
  expect(ledger.submitted).toEqual([]);

  // Pick pdUSD and import again: all five, listed before signing with their money.
  await money(page, /pdUSD, PayDay demo dollar/).click();
  await importFile(page);
  await expect(box.locator(".notice-ok")).toContainText("Added 5 team members");
  await expect(form(page).getByTestId("import-held")).toHaveCount(0);
  const willAdd = form(page).getByTestId("will-add");
  await expect(willAdd).toContainText("5 people will be added when you sign:");
  for (const n of NAMES) await expect(willAdd).toContainText(n);
  await expect(willAdd).toContainText("$8.00 pdUSD every two weeks");

  await form(page).getByRole("button", { name: "Create payroll" }).click();
  const created = page.getByTestId("created-notice");
  await expect(created).toContainText("Demo A is set up. 5 people added:", { timeout: 30_000 });
  for (const n of NAMES) await expect(created).toContainText(n);
  expect(signs()).toBe(1);
  await expect(page.getByTestId("tile-balance")).toContainText("Balance (pdUSD)");
  // On the ledger: five payees, paid in pdUSD.
  expect(newestPot(ledger)).toEqual({ payees: 5, unit: pdusd.unit });
  // The notice goes away cleanly (devnet chaos run 12-11: its effect handed React a non-function cleanup and the page died on Disconnect).
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByTestId("created-notice")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Test wallet" })).toBeVisible();
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("switching money after an import: the row that named pdUSD stops Create", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  await expect(form(page).getByTestId("approver-preview")).toBeVisible({ timeout: 15_000 });
  await form(page).getByRole("textbox", { name: /^Team name/ }).fill("Demo A");
  await money(page, /pdUSD, PayDay demo dollar/).click(); // the file has a pdUSD row
  await importFile(page);
  await money(page, /US dollars \(tUSDM\)/).click();
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  await expect(form(page).locator(".person-row").nth(3)).toContainText("Your spreadsheet gave this amount in pdUSD; this payroll pays in tUSDM.");
  await expect(form(page).getByTestId("will-add")).toContainText("Fix the team members above");
  await page.waitForTimeout(1_500);
  expect(signs()).toBe(0);
  expect(ledger.submitted).toEqual([]);
  expect(errors).toEqual([]);
});

test("New payroll starts at tUSDM, whatever the open payroll pays in; an empty form says nobody will be added", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  await signedIn(page, { pdusdPayroll: record.pot.policyId + "0f".repeat(32) });
  await expect(page.getByTestId("tile-balance")).toContainText("Balance (pdUSD)", { timeout: 15_000 });
  await page.getByTestId("new-payroll").click();
  await expect(money(page, /US dollars \(tUSDM\)/).locator("input")).toBeChecked();
  await expect(form(page).getByTestId("will-add")).toContainText("No team members will be added now.");
  expect(errors).toEqual([]);
});

// Review M-1 (12-11): the setup notice counted the people on the chain at
// every read, so the next Add a team member turned it red ("…lists 6 people on
// it, not the 5 you signed for"). It's counted once, at the read that finds
// the new payroll, and stays as it was.
test("the set-up notice stays as it was after adding someone else", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  await signedIn(page);
  await expect(form(page).getByTestId("approver-preview")).toBeVisible({ timeout: 15_000 });
  await form(page).getByRole("textbox", { name: /^Team name/ }).fill("Demo A");
  await money(page, /pdUSD, PayDay demo dollar/).click(); // the file has a pdUSD row
  await importFile(page);
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  const created = page.getByTestId("created-notice");
  await expect(created).toContainText("Demo A is set up. 5 people added:", { timeout: 30_000 });

  const card = page.locator("#add-member");
  await card.getByRole("textbox", { name: /^Name/ }).fill("Mo Patel");
  await card.getByRole("textbox", { name: /^Their wallet address/ }).fill(someone(0x16));
  await card.getByRole("textbox", { name: /^Pay each payday/ }).fill("9");
  await card.getByRole("button", { name: /^Add / }).click();
  await expect(card.locator(".notice-ok")).toContainText("Added.", { timeout: 30_000 });
  await expect(page.locator("table.data tbody tr .member-name")).toHaveCount(6, { timeout: 30_000 });
  await expect(created).toContainText("Demo A is set up. 5 people added:");
  await expect(created.locator(".notice-error")).toHaveCount(0);
  // Fresh reads keep coming after an action (BUG 4's follow-ups): still green after the next one.
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(1_500);
  await expect(created.locator(".notice-error")).toHaveCount(0);
  await expect(created).toContainText("5 people added");
  expect(errors).toEqual([]);
});
