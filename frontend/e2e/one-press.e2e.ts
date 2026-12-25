// One press, one payment. The answer to sending gets lost (or the wait for the
// block does), the payment lands anyway, and the app finds that out by itself.
// By then the card must not still say "the buttons stay off", nor keep its form
// filled in next to a button that is on again: one more press would send it a
// second time. The built app, a fake ledger (./ledger.ts), made-up keys.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MeshWallet, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { keyHashOf } from "../../off-chain/src/payday/contract.js";
import { potDatumData, type Payee, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const $ = (d: number) => BigInt(d) * 1_000_000n;
const POT = record.pot.policyId + "5c".repeat(32);
const POT2 = record.pot.policyId + "7d".repeat(32);
const PRIYA = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0); // made up
const SAM = serializeAddressObj(pubKeyAddress("44".repeat(28)), 0); // made up

test.setTimeout(120_000);

const week = (address: string, over: Partial<Payee> = {}): Payee => ({ address, amount: $(100), start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null, ...over });
type Start = { payees?: (me: string) => Payee[]; two?: boolean; none?: boolean };
/** Signed in as the approver of Northwind Studio ($1,000); `two`: and of Lakeside ($5,000); `none`: of no payroll yet. The wallet holds $3,000. */
async function open(page: Page, s: Start = {}) {
  const ledger = new FakeLedger(3_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const pot = (id: string, tx: string, held: bigint, payees: Payee[]) => {
    const datum: PotDatum = { team: { members: [keyHashOf(me)], threshold: 1 }, unit: { policy: pdusd.policyId, name: pdusd.assetNameHex }, payees };
    ledger.add({ address: record.pot.address, tx_hash: tx.repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: pdusd.unit, quantity: String(held) }, { unit: id, quantity: "1" }], inline_datum: serializeData(potDatumData(datum)) });
  };
  if (!s.none) pot(POT, "a5", $(1000), s.payees?.(me) ?? []);
  if (s.two) pot(POT2, "c4", $(5000), []);
  ledger.add({ address: me, tx_hash: "b1".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "b1".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "90000000" }, { unit: pdusd.unit, quantity: String($(3000)) }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  let signs = 0;
  await connectableWallet(page, ledger, wallet, me, { beforeSign: async () => void signs++ });
  await page.addInitScript(([names, people]) => {
    if (!localStorage.getItem("payday.payrollNames")) localStorage.setItem("payday.payrollNames", JSON.stringify(names));
    localStorage.setItem("payday.names", JSON.stringify(people));
  }, [{ [POT]: "Northwind Studio", ...(s.two ? { [POT2]: "Lakeside" } : {}) }, { [SAM]: "Sam Chen" }] as const);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  if (s.two) await page.getByTestId("payroll-card").filter({ hasText: "Northwind Studio" }).click();
  if (s.none) await expect(page.getByText("Signed in with your wallet")).toBeVisible({ timeout: 15_000 });
  else await expect(page.getByTestId("payroll-title")).toHaveText("Northwind Studio", { timeout: 15_000 });
  return { ledger, me, signs: () => signs };
}
/** The next payments reach the network, but the page never hears so. */
const loseAnswers = (page: Page, ledger: FakeLedger) =>
  page.route("**/chain/tx/submit", async (r) => {
    ledger.submit(r.request().postDataBuffer()!.toString("hex"));
    await r.abort("internetdisconnected");
  });
const held = (ledger: FakeLedger, id = POT) => BigInt(ledger.at(record.pot.address).find((u) => u.amount.some((a) => a.unit === id))!.amount.find((a) => a.unit === pdusd.unit)?.quantity ?? "0");
const balance = (page: Page) => page.getByTestId("tile-balance").locator(".tile-value");
const landed = (page: Page) => expect(page.getByText("Your last payment went through")).toBeVisible({ timeout: 60_000 });
const funds = (page: Page) => page.locator("#add-funds");
const money = (page: Page) => funds(page).getByRole("textbox", { name: /^Amount/ });
const addMoney = (page: Page) => funds(page).locator("button.btn-primary").click();

test("Add funds: the answer gets lost but it lands; one more press doesn't add it again", async ({ page }) => {
  const { ledger, signs } = await open(page);
  await loseAnswers(page, ledger);
  await money(page).fill("400");
  await addMoney(page);
  await expect(funds(page).locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
  await landed(page);
  await expect(balance(page)).toHaveText("$1,400.00", { timeout: 15_000 });
  await expect(funds(page).locator("button.btn-primary")).toBeEnabled();
  await addMoney(page); // somebody who only looks at this card
  await page.waitForTimeout(6_000);
  expect({ signs: signs(), sent: ledger.submitted.length, held: held(ledger) }).toEqual({ signs: 1, sent: 1, held: $(1400) });
  await expect(money(page)).toHaveValue("");
  await expect(funds(page).locator(".notice-error")).toHaveCount(0);
});

test("Add funds: after it worked, one more press doesn't add it again", async ({ page }) => {
  const { ledger, signs } = await open(page);
  await money(page).fill("400");
  await addMoney(page);
  await expect(funds(page).locator(".notice-ok")).toContainText("Funds added.", { timeout: 40_000 });
  await expect(balance(page)).toHaveText("$1,400.00", { timeout: 15_000 });
  await addMoney(page);
  await page.waitForTimeout(6_000);
  expect({ signs: signs(), sent: ledger.submitted.length }).toEqual({ signs: 1, sent: 1 });
});

test("Add funds: the message and the amount stay with their own payroll", async ({ page }) => {
  const { ledger } = await open(page, { two: true });
  await money(page).fill("400");
  await addMoney(page);
  const done = funds(page).locator(".notice-ok");
  await expect(done).toContainText("Funds added.", { timeout: 40_000 });
  await money(page).fill("75");
  await page.getByTestId("payroll-card").filter({ hasText: "Lakeside" }).click();
  await expect(page.getByTestId("payroll-title")).toHaveText("Lakeside");
  await expect(done).toHaveCount(0);
  await expect(money(page)).toHaveValue("");
  await page.getByTestId("payroll-card").filter({ hasText: "Northwind Studio" }).click();
  await expect(done).toContainText("Funds added.");
  expect(ledger.submitted).toHaveLength(1);
});

for (const lost of [true, false])
  test(`Add a team member: ${lost ? "the answer gets lost but it lands" : "after it worked"}; one more press doesn't add them twice`, async ({ page }) => {
    const { ledger, signs } = await open(page);
    if (lost) await loseAnswers(page, ledger);
    const card = page.locator("#add-member");
    await card.getByRole("textbox", { name: /^Name/ }).fill("Priya Nair");
    await card.getByRole("textbox", { name: /^Their wallet address/ }).fill(PRIYA);
    await card.getByRole("textbox", { name: /^Pay each payday/ }).fill("100");
    await card.locator("button.btn-primary").click();
    if (lost) await landed(page);
    else await expect(card.locator(".notice-ok")).toContainText("Added.", { timeout: 40_000 });
    await expect(page.locator(".member-name")).toHaveText(["Priya Nair"], { timeout: 15_000 });
    await expect(card.locator("button.btn-primary")).toBeEnabled();
    await card.locator("button.btn-primary").click();
    await page.waitForTimeout(6_000);
    expect({ signs: signs(), sent: ledger.submitted.length, people: await page.locator(".member-name").count() }).toEqual({ signs: 1, sent: 1, people: 1 });
    await expect(card.locator(".notice-error")).toHaveCount(0);
  });

for (const none of [false, true])
  test(`${none ? "The first payroll" : "New payroll"}: the answer gets lost but it lands; the filled-in form is gone, so it can't be created twice`, async ({ page }) => {
    const { ledger, signs } = await open(page, { none });
    await loseAnswers(page, ledger);
    if (!none) await page.getByTestId("new-payroll").click();
    const form = page.locator("#set-up");
    await form.getByRole("textbox", { name: /^Team name/ }).fill("Lakeside");
    await form.getByRole("button", { name: "Create payroll" }).click();
    await landed(page);
    await expect(page.getByTestId("payroll-card")).toHaveCount(none ? 1 : 2, { timeout: 15_000 });
    const again = form.getByRole("button", { name: "Create payroll" });
    if (await again.count()) await again.click();
    await page.waitForTimeout(6_000);
    expect({ signs: signs(), sent: ledger.submitted.length, payrolls: await page.getByTestId("payroll-card").count() }).toEqual({ signs: 1, sent: 1, payrolls: none ? 1 : 2 });
    await expect(form).toHaveCount(0);
  });

test("Stop pay and Collect: the answer gets lost but it lands; the old message goes, and there is nothing to press twice", async ({ page }) => {
  const { ledger } = await open(page, { payees: (me) => [week(SAM), week(me)] });
  await loseAnswers(page, ledger);
  await page.getByRole("button", { name: "Manage Sam Chen" }).click();
  const team = page.locator("table.data");
  await team.getByRole("button", { name: "Stop pay" }).click();
  await expect(team.locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
  await landed(page);
  await expect(team.getByRole("button", { name: "Stop pay" })).toHaveCount(0, { timeout: 15_000 });
  await expect(team.locator(".notice-error")).toHaveCount(0);

  await page.getByRole("tab", { name: "My pay" }).click();
  const pay = page.getByTestId("pay-card");
  await pay.getByRole("button", { name: "Collect my pay" }).click();
  await expect(pay.locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
  await landed(page);
  await expect(pay.locator(".ready strong")).toHaveText("$0.00", { timeout: 15_000 });
  await expect(pay.getByRole("button", { name: "Collect my pay" })).toBeDisabled();
  await expect(pay.locator(".notice-error")).toHaveCount(0);
  expect(ledger.submitted).toHaveLength(2);
});

test("it never went through: the form is still filled in, so nobody types it all again", async ({ page }) => {
  const { ledger } = await open(page);
  await page.route("**/chain/tx/submit", (r) => r.abort("internetdisconnected"));
  const card = page.locator("#add-member");
  await card.getByRole("textbox", { name: /^Name/ }).fill("Priya Nair");
  await card.getByRole("textbox", { name: /^Their wallet address/ }).fill(PRIYA);
  await card.getByRole("textbox", { name: /^Pay each payday/ }).fill("100");
  await card.locator("button.btn-primary").click();
  await expect(card.locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
  // The payroll moves on in another transaction: the lost one can never land now.
  const at = [...ledger.utxos.entries()].find(([, u]) => u.amount.some((a) => a.unit === POT))!;
  ledger.utxos.delete(at[0]);
  ledger.add({ ...at[1], tx_hash: "a7".repeat(32) });
  await expect(page.getByText("Your last payment didn't go through")).toBeVisible({ timeout: 40_000 });
  await expect(card.locator(".notice-error")).toHaveCount(0);
  await expect(card.getByRole("textbox", { name: /^Name/ })).toHaveValue("Priya Nair");
  await expect(card.getByRole("textbox", { name: /^Pay each payday/ })).toHaveValue("100");
  await expect(card.locator("button.btn-primary")).toBeEnabled();
});
