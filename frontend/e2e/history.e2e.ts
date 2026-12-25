// Payment history reads every transaction of a payroll through the chain
// provider, so a read can be slow and can hit the provider's limits:
// - a slow, older read (started before the person changed the period) that
//   finishes last must not replace the newer one, and Refresh is off while a
//   read runs;
// - when the provider refuses (402: the day's requests are used up), the list
//   keeps what it read and says plainly why it may be short.
// The built app, a fake ledger (./ledger.ts) and a key made up for this run.
// Each transaction here only funds the payroll; the amounts tell them apart.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, MeshWallet, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const POT_ID = record.pot.policyId + "c3".repeat(32);
const LIST = /\/chain\/assets\/[0-9a-f]+\/transactions/;
const DETAILS = /\/chain\/txs\/([0-9a-f]{64})\/utxos$/;

/** An ADA payroll this wallet approves, and its transactions as `ada` per hash (each a funding). */
async function setUp(page: Page) {
  const ledger = new FakeLedger();
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const datum: PotDatum = { team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 }, unit: { policy: "", name: "" }, payees: [] };
  const inline = serializeData(potDatumData(datum));
  ledger.add({ address: record.pot.address, tx_hash: "c0".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }, { unit: POT_ID, quantity: "1" }], inline_datum: inline });
  ledger.add({ address: me, tx_hash: "c1".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "50000000" }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript((id) => localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "History Payroll" })), POT_ID);
  /** A transaction that set the payroll up with `ada` in it. */
  const funding = (ada: number) => ({ inputs: [], outputs: [{ address: record.pot.address, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000) }, { unit: POT_ID, quantity: "1" }], inline_datum: inline }] });
  // Anything that ever shows `999 tADA` (the stale read's amount).
  await page.addInitScript(() => {
    const w = window as unknown as { sawStale: boolean };
    w.sawStale = false;
    new MutationObserver(() => {
      if ((document.body?.innerText ?? "").includes("999 tADA")) w.sawStale = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return { ledger, funding };
}
const tx = (n: number) => n.toString(16).padStart(64, "0");
const yesterday = () => Math.floor(Date.now() / 1000) - 86_400;

test("an older read that finishes last doesn't replace the newer one; Refresh is off while a read runs", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, funding } = await setUp(page);
  // The list answers differently each time: 1st [111 tADA]; 2nd (held, then) [999 tADA]; 3rd [333 tADA].
  const amounts = new Map([[tx(1), 111], [tx(2), 999], [tx(3), 333]]);
  let lists = 0;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(LIST, async (r) => {
    const n = ++lists;
    if (n === 2) await held;
    await r.fulfill({ json: [{ tx_hash: tx(Math.min(n, 3)), block_time: yesterday() }] });
  });
  await page.route(DETAILS, (r) => r.fulfill({ json: funding(amounts.get(r.request().url().match(DETAILS)![1])!) }));

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await page.getByRole("tab", { name: "Payment history" }).click();
  const table = page.locator("table.data");
  await expect(table).toContainText("111 tADA", { timeout: 15_000 });
  const refresh = page.getByRole("button", { name: /Refresh|Reading…/ });
  await expect(refresh).toBeEnabled();

  // "This year": a new read (held by the provider). Refresh is off meanwhile.
  await page.getByLabel("When").selectOption("this-year");
  await expect.poll(() => lists).toBe(2);
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText("Reading…");
  // Back to "All time" before it answers: a third read, which answers at once.
  await page.getByLabel("When").selectOption("all");
  await expect(table).toContainText("333 tADA", { timeout: 15_000 });
  // Now the held read answers, last: it must not replace what's shown.
  release();
  await page.waitForTimeout(2_000);
  await expect(table).toContainText("333 tADA");
  await expect(table).not.toContainText("999 tADA");
  expect(await page.evaluate(() => (window as unknown as { sawStale: boolean }).sawStale)).toBe(false);
  await expect(refresh).toBeEnabled();
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("the provider's daily limit runs out mid-read: the list keeps what it read and says why it may be short", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, funding } = await setUp(page);
  await page.route(LIST, (r) => r.fulfill({ json: [{ tx_hash: tx(1), block_time: yesterday() }, { tx_hash: tx(2), block_time: yesterday() - 60 }] }));
  await page.route(DETAILS, (r) =>
    r.request().url().includes(tx(2)) ? r.fulfill({ status: 402, json: { status_code: 402, error: "Project Over Limit", message: "Usage is over limit." } }) : r.fulfill({ json: funding(111) }),
  );

  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await page.getByRole("tab", { name: "Payment history" }).click();
  await expect(page.locator("table.data")).toContainText("111 tADA", { timeout: 15_000 });
  await expect(page.getByText("The chain data provider's daily request limit is used up")).toBeVisible();
  await expect(page.getByText("Try again tomorrow")).toBeVisible();
  await expect(page.getByText("No payments yet")).toHaveCount(0);
  const card = page.locator("section.card", { has: page.getByRole("heading", { name: "Payment history" }) });
  await expect(card.locator(".notice-error")).toHaveCount(0); // not an error that throws the list away
  expect(ledger.missing).toEqual([]);
  expect(errors.filter((e) => !/status of 402/.test(e))).toEqual([]);
});
