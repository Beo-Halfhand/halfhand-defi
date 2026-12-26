// 1. The same person is on a payroll twice, alike in everything, and one of the
//    two is taken off meanwhile: from an old page, nobody can tell which one a
//    row meant, so "Stop pay" and "Remove" must reach nobody.
// 2. Two tabs, and the answer to a payment gets lost: the tab that sent it says
//    how it ended, also when the other tab found out first.
// 3. Two approvers press "Stop pay" at the same moment: the second is told that
//    somebody else used the payroll.
// The built app, a fake ledger (./ledger.ts), made-up keys and names.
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
const who = (b: string) => serializeAddressObj(pubKeyAddress(b.repeat(28)), 0); // made up
const [SAM, MAYA] = [who("44"), who("55")];
const START = Date.now() - 8 * DAY;

test.setTimeout(150_000);

const paid = (address: string): Payee => ({ address, amount: $(100), start: START, period: 7 * DAY, claimed: 0n, end: null });
/** Stopped half a day ago and paid in full: can be removed. */
const left = (address: string): Payee => ({ ...paid(address), claimed: $(100), end: START + 7.5 * DAY });

type Approver = { wallet: MeshWallet; me: string };
async function approver(ledger: FakeLedger, coins: string): Promise<Approver> {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  ledger.add({ address: me, tx_hash: coins.repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: coins.repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "90000000" }, { unit: pdusd.unit, quantity: String($(3000)) }], inline_datum: null });
  return { wallet, me };
}
/** The payroll sits at transaction `tx` now, with these people. */
function put(ledger: FakeLedger, tx: string, team: Approver[], payees: Payee[]) {
  for (const [k, u] of [...ledger.utxos]) if (u.amount.some((a) => a.unit === POT)) ledger.utxos.delete(k);
  const datum: PotDatum = { team: { members: team.map((a) => keyHashOf(a.me)), threshold: 1 }, unit: { policy: pdusd.policyId, name: pdusd.assetNameHex }, payees };
  ledger.add({ address: record.pot.address, tx_hash: tx.repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "3000000" }, { unit: pdusd.unit, quantity: String($(1000)) }, { unit: POT, quantity: "1" }], inline_datum: serializeData(potDatumData(datum)) });
}
async function open(page: Page, ledger: FakeLedger, a: Approver, beforeSign: () => Promise<void> = async () => undefined) {
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, a.wallet, a.me, { beforeSign });
  await page.addInitScript(([pots, people]) => {
    localStorage.setItem("payday.payrollNames", JSON.stringify(pots));
    localStorage.setItem("payday.names", JSON.stringify(people));
  }, [{ [POT]: "Northwind Studio" }, { [SAM]: "Sam Chen", [MAYA]: "Maya Ortiz" }] as const);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(page.getByTestId("payroll-title")).toHaveText("Northwind Studio", { timeout: 20_000 });
}
const team = (page: Page) => page.locator("table.data");
const names = (page: Page) => page.locator(".member-name");
const chips = (page: Page) => team(page).locator('td[data-label="Status"] .chip');
const press = async (page: Page, name: string, nth: number, button: "Stop pay" | "Remove") => {
  await page.getByRole("button", { name: `Manage ${name}` }).nth(nth).click();
  await team(page).getByRole("button", { name: button }).click();
};

for (const button of ["Stop pay", "Remove"] as const)
  for (const nth of [0, 1])
    test(`${button}: on the page twice, one of the two is gone since; pressed on ${nth ? "the second" : "the first"}: refused, the one left isn't touched`, async ({ page }) => {
      const ledger = new FakeLedger(1_000);
      const me = await approver(ledger, "b1");
      const sam = (button === "Remove" ? left : paid)(SAM);
      put(ledger, "a5", [me], [sam, sam, paid(MAYA)]);
      let signs = 0;
      await open(page, ledger, me, async () => void signs++);
      await expect(names(page)).toHaveText(["Sam Chen", "Sam Chen", "Maya Ortiz"]);
      put(ledger, "a7", [me], [sam, paid(MAYA)]);
      await press(page, "Sam Chen", nth, button);
      await expect(team(page).locator(".notice-error, .notice-ok").first()).toHaveText("This payroll changed while you were looking. Nothing was sent. Reload the page, then try again.", { timeout: 30_000 });
      expect({ signs, sent: ledger.submitted.length }).toEqual({ signs: 0, sent: 0 });
    });

test("Stop pay: on the payroll twice and nothing changed: stops the one on that row", async ({ page }) => {
  const ledger = new FakeLedger(1_000);
  const me = await approver(ledger, "b1");
  put(ledger, "a5", [me], [paid(SAM), paid(SAM), paid(MAYA)]);
  await open(page, ledger, me);
  await press(page, "Sam Chen", 1, "Stop pay");
  await expect(team(page).locator(".notice-ok")).toContainText("Pay stopped for Sam Chen.", { timeout: 40_000 });
  await expect(chips(page)).toHaveText(["Ready to collect", "Stopping", "Ready to collect"], { timeout: 15_000 });
  expect(ledger.submitted).toHaveLength(1);
});

for (const lands of [true, false])
  test(`two tabs, the answer gets lost, the other tab finds out first: ${lands ? "it went through, and" : "it didn't, and"} the tab that sent it says so`, async ({ context }) => {
    const ledger = new FakeLedger(1_000);
    const me = await approver(ledger, "b1");
    put(ledger, "a5", [me], []);
    const [sender, other] = [await context.newPage(), await context.newPage()];
    await open(sender, ledger, me);
    await open(other, ledger, me);
    // The payment goes out (or never arrives), and the sender hears nothing more until the other tab knows.
    let deaf = false;
    await sender.route("**/chain/**", (r) => (deaf ? r.abort("internetdisconnected") : r.fallback()));
    await sender.route("**/chain/tx/submit", async (r) => {
      if (lands) ledger.submit(r.request().postDataBuffer()!.toString("hex"));
      deaf = true;
      await r.abort("internetdisconnected");
    });
    const funds = sender.locator("#add-funds");
    const amount = funds.getByRole("textbox", { name: /^Amount/ });
    await amount.fill("400");
    await funds.locator("button.btn-primary").click();
    await expect(funds.locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
    if (!lands) put(ledger, "a7", [me], []); // the payroll moved on: the lost payment can never land now
    const ended = lands ? "Your last payment went through" : "Your last payment didn't go through";
    await expect(other.getByText(ended)).toBeVisible({ timeout: 60_000 });
    deaf = false;
    await expect(sender.getByText(ended)).toBeVisible({ timeout: 40_000 });
    await expect(funds.locator(".notice-error")).toHaveCount(0);
    await expect(amount).toHaveValue(lands ? "" : "400"); // nothing was sent: nobody types it again
    await expect(sender.getByTestId("tile-balance").locator(".tile-value")).toHaveText(lands ? "$1,400.00" : "$1,000.00", { timeout: 15_000 });
    await expect(funds.locator("button.btn-primary")).toBeEnabled();
  });

test("two approvers press Stop pay at the same moment: one lands, the other is told somebody else used this payroll", async ({ browser }) => {
  const ledger = new FakeLedger(3_000);
  const both = [await approver(ledger, "b1"), await approver(ledger, "b2")];
  put(ledger, "a5", both, [paid(SAM), paid(MAYA)]);
  const pages = await Promise.all(both.map(async () => (await browser.newContext()).newPage()));
  let waiting = 0;
  let go!: () => void;
  const ready = new Promise<void>((r) => (go = r));
  const hold = async () => {
    if (++waiting === 2) go();
    await ready; // both wallets are open on the same payroll
  };
  for (const [i, p] of pages.entries()) await open(p, ledger, both[i], hold);
  await Promise.all([press(pages[0], "Sam Chen", 0, "Stop pay"), press(pages[1], "Maya Ortiz", 0, "Stop pay")]);
  const said = await Promise.all(
    pages.map(async (p) => {
      const n = team(p).locator(".notice-ok, .notice-error").first();
      await expect(n).toBeVisible({ timeout: 40_000 });
      return n.innerText();
    }),
  );
  expect(ledger.submitted).toHaveLength(1);
  expect(said.filter((t) => t.includes("Pay stopped for"))).toHaveLength(1);
  const no = said.find((t) => !t.includes("Pay stopped for"))!;
  expect(no).toContain("Someone else used this payroll at the same moment");
  expect(no).toContain("changed nothing");
  expect(no).not.toMatch(/coin|Ledger/);
  // And both lists show what is true now, without a reload.
  const stopped = said[0].includes("Pay stopped for") ? 0 : 1;
  for (const p of pages) await expect(chips(p).nth(stopped)).toHaveText("Stopping", { timeout: 20_000 });
  for (const p of pages) await expect(chips(p).nth(1 - stopped)).toHaveText("Ready to collect");
  await Promise.all(pages.map((p) => p.context().close()));
});
