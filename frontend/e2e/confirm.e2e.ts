// After a transaction the app waits for the chain, then every screen reads it
// again (preprod 12-10: after a claim, My pay still offered the claimed $100,
// the Payroll card and the header balance were stale).
//
// The built app, a fake ledger (./ledger.ts) and a wallet whose key is made up
// for this run: the person claims their week. Between "sent" and "recorded"
// the app must say "Confirming on chain…" and keep Claim off; once recorded,
// My pay, the Payroll card and the header all show the new state.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, MeshWallet, serializeData } from "@meshsdk/core";
import { Address, toTxUnspentOutput } from "@meshsdk/core-cst";
import { expect, test, type Page } from "@playwright/test";

import { potDatumData, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger, toMesh } from "./ledger";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const pdusd = JSON.parse(readFileSync(join(root, "deployments/preprod.pdusd.json"), "utf8"));
const DAY = 86_400_000;
const DOLLAR = 1_000_000n;
const POT_ID = record.pot.policyId + "dfb2a97143e119e224de44ff49db1dcb7d3bd68d2e89c40f3fc5ca12631284a7";

// Any page error or console error fails the test, except the browser's own
// "Failed to load resource: 404" lines, which are counted separately: while a
// transaction is unrecorded, asking the provider for it answers 404.
function collectErrors(page: Page): { errors: string[]; notFound: string[] } {
  const errors: string[] = [];
  const notFound: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/^Failed to load resource: .* 404/.test(m.text())) errors.push(`console.error: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() === 404) notFound.push(new URL(r.url()).pathname);
  });
  return { errors, notFound };
}

/** A CIP-30 wallet in the page, backed by a key and the fake ledger here. */
async function connectableWallet(page: Page, ledger: FakeLedger, wallet: MeshWallet, address: string) {
  await page.exposeFunction("ledgerUtxos", () => ledger.at(address).map((u) => toTxUnspentOutput(toMesh(u)).toCbor()));
  await page.exposeFunction("ledgerSign", (tx: string) => wallet.signTx(tx, true, false));
  await page.addInitScript((hex: string) => {
    const w = window as unknown as { ledgerUtxos: () => Promise<string[]>; ledgerSign: (tx: string) => Promise<string> };
    const api = {
      getNetworkId: async () => 0,
      getUtxos: () => w.ledgerUtxos(),
      getCollateral: async () => [],
      getBalance: async () => "00",
      getUsedAddresses: async () => [hex],
      getUnusedAddresses: async () => [],
      getChangeAddress: async () => hex,
      getRewardAddresses: async () => [],
      getExtensions: async () => [],
      signTx: (tx: string) => w.ledgerSign(tx),
      signData: async () => Promise.reject({ code: 2, info: "declined" }),
      submitTx: async () => Promise.reject({ code: 2, info: "declined" }),
      experimental: { getCollateral: async () => [] },
    };
    (window as unknown as { cardano: unknown }).cardano = {
      test: { name: "Test wallet", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", apiVersion: "0.1.0", enable: async () => api, isEnabled: async () => true },
    };
  }, Address.fromBech32(address).toBytes());
}

test("after a claim: confirming on chain, Claim off, then My pay, the payroll and the header all show the new state", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors, notFound } = collectErrors(page);
  const ledger = new FakeLedger(5_000);

  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const myKey = deserializeAddress(me).pubKeyHash;

  // Like the 12-10 preprod payroll: pdUSD, 1-of-1, $100 weekly, a week earned, $300 in it.
  // Here the approver is also the person paid, so one wallet sees both screens.
  const datum: PotDatum = {
    team: { members: [myKey], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees: [{ address: me, amount: 100n * DOLLAR, start: Date.now() - 8 * DAY, period: 7 * DAY, claimed: 0n, end: null }],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "aa".repeat(32),
    output_index: 0,
    amount: [
      { unit: "lovelace", quantity: "2198100" },
      { unit: pdusd.unit, quantity: (300n * DOLLAR).toString() },
      { unit: POT_ID, quantity: "1" },
    ],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "bb".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "bb".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });

  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript(
    ([id, addr]) => {
      localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Halfhands Payroll" }));
      localStorage.setItem("payday.names", JSON.stringify({ [addr]: "Sam Chen" }));
    },
    [POT_ID, me],
  );

  await page.goto("/");
  // The bundle pays in the test dollar this test's payroll uses.
  await expect(page.getByText("US dollars (pdUSD, Payday test dollar)")).toBeVisible();
  await page.getByRole("button", { name: "Test wallet" }).click();

  // Header: the connected address (short) and the chain's balance.
  const short = `${me.slice(0, 12)}…${me.slice(-4)}`;
  await expect(page.getByTestId("header-address")).toHaveText(short);
  await expect(page.getByTestId("wallet-balance")).toContainText("105 ADA");

  await page.getByRole("tab", { name: "My pay" }).click();
  const claim = page.getByRole("button", { name: "Claim my pay" });
  await expect(page.locator(".ready strong"), `missing chain data: ${ledger.missing.join(", ")}`).toHaveText("$100.00", { timeout: 15_000 });
  await expect(claim).toBeEnabled();
  await claim.click();

  // Sent, not yet recorded: the app says so and Claim stays off.
  await expect(page.getByText("Confirming on chain…").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Confirming on chain…" })).toBeDisabled();
  expect(ledger.submitted).toHaveLength(1);

  // Recorded: My pay reads again.
  await expect(page.getByText("Paid. The money is in your wallet")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".ready strong")).toHaveText("$0.00");
  await expect(page.locator(".stats").getByText("Already paid to you")).toBeVisible();
  await expect(page.locator(".stats div", { hasText: "Already paid to you" }).locator("dd")).toHaveText("$100.00");
  await expect(page.getByRole("button", { name: "Claim my pay" })).toBeDisabled(); // nothing ready
  await expect(page.getByText("Confirming on chain…")).toHaveCount(0);

  // The header balance is the chain's new one: the claim's network fee and the fee output's ADA left this wallet.
  const lovelace = ledger.at(me).reduce((s, u) => s + BigInt(u.amount.find((a) => a.unit === "lovelace")!.quantity), 0n);
  expect(lovelace).toBeLessThan(105_000_000n);
  const ada = (Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });
  await expect(page.getByTestId("wallet-balance")).toContainText(`${ada} ADA`);
  await expect(page.getByTestId("wallet-balance")).toContainText("$100.00");

  // The payroll card: $100 paid so far; the balance less the pay and Payday's 0.5% fee.
  await page.getByRole("tab", { name: "Payroll" }).click();
  await expect(page.getByRole("heading", { name: "Halfhands Payroll" })).toBeVisible();
  await expect(page.getByText("$100.00 paid so far")).toBeVisible();
  await expect(page.getByText("Balance $199.50.")).toBeVisible();

  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
  // The only 404s: looking for the claim before it was recorded.
  expect(notFound.length).toBeGreaterThan(0);
  expect(notFound.filter((p) => p !== `/chain/txs/${ledger.submitted[0]}`)).toEqual([]);
});
