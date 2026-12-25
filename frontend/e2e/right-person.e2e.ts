// "Stop pay" and "Remove" from an old page: another approver took somebody off
// the payroll meanwhile, so everyone after them moved up one place. The press
// must still reach the person on that row, or nobody. The built app, a fake
// ledger (./ledger.ts), made-up keys and names.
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
const HUNDRED = 100_000_000n;
const POT = record.pot.policyId + "5c".repeat(32);
const who = (b: string) => serializeAddressObj(pubKeyAddress(b.repeat(28)), 0); // made up
const [PRIYA, SAM, MAYA] = [who("33"), who("44"), who("55")];
const NAMES = { [PRIYA]: "Priya Nair", [SAM]: "Sam Chen", [MAYA]: "Maya Ortiz" };

test.setTimeout(90_000);

const paid = (address: string): Payee => ({ address, amount: HUNDRED, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null });
/** Stopped half a day ago and paid in full: can be removed. */
const left = (address: string): Payee => ({ ...paid(address), claimed: HUNDRED, end: Date.now() - DAY / 2 });

/** The approver's page, open on `team`; meanwhile the payroll becomes `now` in another transaction. */
async function oldPage(page: Page, team: Payee[], now: Payee[]) {
  const ledger = new FakeLedger(1_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const put = (tx: string, payees: Payee[]) => {
    const datum: PotDatum = { team: { members: [keyHashOf(me)], threshold: 1 }, unit: { policy: pdusd.policyId, name: pdusd.assetNameHex }, payees };
    ledger.add({ address: record.pot.address, tx_hash: tx.repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: pdusd.unit, quantity: "1000000000" }, { unit: POT, quantity: "1" }], inline_datum: serializeData(potDatumData(datum)) });
  };
  put("a5", team);
  ledger.add({ address: me, tx_hash: "b1".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "b1".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "90000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  let signs = 0;
  await connectableWallet(page, ledger, wallet, me, { beforeSign: async () => void signs++ });
  await page.addInitScript(([pots, people]) => {
    localStorage.setItem("payday.payrollNames", JSON.stringify(pots));
    localStorage.setItem("payday.names", JSON.stringify(people));
  }, [{ [POT]: "Northwind Studio" }, NAMES] as const);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(page.locator(".member-name")).toHaveText(team.map((p) => NAMES[p.address]), { timeout: 15_000 });
  for (const k of [...ledger.utxos.keys()]) if (k.startsWith("a5".repeat(32))) ledger.utxos.delete(k);
  put("a7", now);
  return { ledger, signs: () => signs };
}
const press = async (page: Page, name: string, button: "Stop pay" | "Remove") => {
  await page.getByRole("button", { name: `Manage ${name}` }).click();
  await page.locator("table.data").getByRole("button", { name: button }).click();
};
const notice = (page: Page, tone: "ok" | "error") => page.locator(`table.data .notice-${tone}`);
const row = (page: Page, name: string) => page.locator("table.data tr", { has: page.locator(".member-name", { hasText: name }) });

test("Stop pay from an old page stops the person on that row, not the one who moved up", async ({ page }) => {
  const [priya, sam, maya] = [left(PRIYA), paid(SAM), paid(MAYA)];
  const { ledger } = await oldPage(page, [priya, sam, maya], [sam, maya]);
  await press(page, "Sam Chen", "Stop pay");
  await expect.poll(() => ledger.submitted.length, { timeout: 30_000 }).toBe(1);
  await expect(page.locator(".member-name")).toHaveText(["Sam Chen", "Maya Ortiz"], { timeout: 20_000 });
  await expect(row(page, "Sam Chen").locator(".chip")).toHaveText("Stopping");
  await expect(row(page, "Maya Ortiz").locator(".chip")).toHaveText("Ready to collect");
  // And the page says what it did, though Sam's place moved.
  await expect(notice(page, "ok")).toContainText("Pay stopped for Sam Chen.");
});

test("Remove from an old page removes the person on that row, not the one who moved up", async ({ page }) => {
  const [priya, sam, maya] = [left(PRIYA), left(SAM), left(MAYA)];
  const { ledger } = await oldPage(page, [priya, sam, maya], [sam, maya]);
  await press(page, "Sam Chen", "Remove");
  await expect.poll(() => ledger.submitted.length, { timeout: 30_000 }).toBe(1);
  await expect(page.locator(".member-name")).toHaveText(["Maya Ortiz"], { timeout: 20_000 });
});

for (const button of ["Stop pay", "Remove"] as const)
  test(`${button}: the person is off the payroll already; refused, and nobody else is touched`, async ({ page }) => {
    const make = button === "Remove" ? left : paid;
    const [sam, maya] = [make(SAM), make(MAYA)];
    const { ledger, signs } = await oldPage(page, [sam, maya], [maya]);
    await press(page, "Sam Chen", button);
    await expect(notice(page, "error")).toHaveText("Sam Chen isn't on this payroll any more. Nothing was sent. Reload the page to see the team.", { timeout: 20_000 });
    expect({ signs: signs(), sent: ledger.submitted.length }).toEqual({ signs: 0, sent: 0 });
  });
