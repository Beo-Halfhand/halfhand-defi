// One money action at a time, from the moment it starts: someone paid from two
// payrolls presses Collect on one, and while their wallet's popup is still
// open (nothing signed yet) the other card's Collect is off. Only one
// transaction is sent. The built app, a fake ledger (./ledger.ts) and a key
// made up for this run.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MeshWallet, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const DOLLAR = 1_000_000n;
const POT_A = record.pot.policyId + "a1".repeat(32);
const POT_B = record.pot.policyId + "b2".repeat(32);

/** This wallet paid $100 a week, a week earned, from two payrolls someone else runs (a made-up key). */
async function twoPayrolls(page: Page, beforeSign: () => Promise<void>) {
  const ledger = new FakeLedger(3_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  for (const [id, hash] of [[POT_A, "a0"], [POT_B, "b0"]]) {
    const datum: PotDatum = {
      team: { members: ["33".repeat(28)], threshold: 1 },
      unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
      payees: [{ address: me, amount: 100n * DOLLAR, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
    };
    ledger.add({
      address: record.pot.address,
      tx_hash: hash.repeat(32),
      output_index: 0,
      amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: (300n * DOLLAR).toString() }, { unit: id, quantity: "1" }],
      inline_datum: serializeData(potDatumData(datum)),
    });
  }
  ledger.add({ address: me, tx_hash: "cd".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "cd".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me, { beforeSign });
  await page.addInitScript(([a, b]) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [a]: "Studio A", [b]: "Studio B" })), [POT_A, POT_B]);
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await page.getByRole("tab", { name: "My pay" }).click();
  const cardA = page.locator('[data-testid="pay-card"][data-payroll="Studio A"]');
  const cardB = page.locator('[data-testid="pay-card"][data-payroll="Studio B"]');
  await expect(cardA.locator(".ready strong")).toHaveText("$100.00", { timeout: 15_000 });
  await expect(cardB.locator(".ready strong")).toHaveText("$100.00");
  return { ledger, cardA, cardB, collectB: cardB.locator("button", { hasText: /Collect from Studio B|Check your wallet|Confirming/ }) };
}

test("Collect on one payroll: while the wallet is open, the other payroll's Collect is off, and one payment is sent", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  let signs = 0;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const { ledger, cardA, cardB, collectB } = await twoPayrolls(page, async () => {
    signs++;
    await held; // the person is still looking at the wallet's popup
  });
  await expect(collectB).toBeEnabled();

  await cardA.getByRole("button", { name: "Collect from Studio A" }).click();
  await expect.poll(() => signs, { timeout: 30_000 }).toBe(1); // A's wallet popup is open
  await expect(cardA.getByRole("button", { name: "Check your wallet…" })).toBeDisabled();
  await expect(collectB).toBeDisabled();
  await collectB.click({ force: true }); // a press on the off button does nothing
  await page.waitForTimeout(500);
  expect(signs).toBe(1);

  release();
  await expect(cardA.getByText("Paid. The money is in your wallet")).toBeVisible({ timeout: 60_000 });
  expect(ledger.submitted).toHaveLength(1);
  expect(signs).toBe(1);
  // Settled: B's Collect is back on, with its own $100 still ready.
  await expect(cardB.locator(".ready strong")).toHaveText("$100.00");
  await expect(cardB.getByRole("button", { name: "Collect from Studio B" })).toBeEnabled();
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("the wallet's popup is closed without signing: nothing is sent and every Collect is back on", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  let decline!: () => void;
  const declined = new Promise<void>((r) => (decline = r));
  const { ledger, cardA, collectB } = await twoPayrolls(page, async () => {
    await declined;
    throw Object.assign(new Error("user declined"), { code: 2, info: "User declined to sign" });
  });
  await cardA.getByRole("button", { name: "Collect from Studio A" }).click();
  await expect(collectB).toBeDisabled();
  decline();
  await expect(cardA.locator(".notice-error")).toBeVisible({ timeout: 30_000 });
  await expect(cardA.getByRole("button", { name: "Collect from Studio A" })).toBeEnabled();
  await expect(collectB).toBeEnabled();
  expect(ledger.submitted).toHaveLength(0);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});
