// Saturday plan (hand test 12-11), in the built app:
//  A. "Your payrolls": one card per payroll under the header (name, currency,
//     balance, next payday, people, a "Needs funds" flag), click to open, the
//     last card "+ Start a new payroll". It replaces the header picker.
//  B. "Manage" on each team member: Stop pay and Remove live in a panel under
//     the row; Change pay is shown as coming soon (design only).
// Made-up keys and demo names only; nothing reaches a real network.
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
const potId = (b: string) => record.pot.policyId + b.repeat(32);
const KAI = serializeAddressObj(pubKeyAddress("44".repeat(28)), 0); // made up
const ROSA = serializeAddressObj(pubKeyAddress("55".repeat(28)), 0); // made up

type Payee = PotDatum["payees"][number];
type Pot = { id: string; name: string | null; held: bigint; payees: (me: string) => Payee[] };

/** Payrolls this wallet approves (a null name: created in another browser), and a wallet with $100 pdUSD. */
async function payrolls(page: Page, pots: Pot[], landAfterMs = 3_000) {
  const ledger = new FakeLedger(landAfterMs);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  pots.forEach((p, i) => {
    const datum: PotDatum = { team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 }, unit: { policy: pdusd.policyId, name: pdusd.assetNameHex }, payees: p.payees(me) };
    ledger.add({
      address: record.pot.address,
      tx_hash: (0xa0 + i).toString(16).repeat(32),
      output_index: 0,
      amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: String(p.held) }, { unit: p.id, quantity: "1" }],
      inline_datum: serializeData(potDatumData(datum)),
    });
  });
  ledger.add({ address: me, tx_hash: "d2".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "d2".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "55000000" }, { unit: pdusd.unit, quantity: String(100n * DOLLAR) }], inline_datum: null });
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  const names = Object.fromEntries(pots.filter((p) => p.name).map((p) => [p.id, p.name]));
  await page.addInitScript(
    ([n, people]) => {
      localStorage.setItem("payday.payrollNames", n);
      localStorage.setItem("payday.names", people);
    },
    [JSON.stringify(names), JSON.stringify({ [me]: "Me", [KAI]: "Kai Brooks", [ROSA]: "Rosa Diaz" })],
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  return { ledger, me };
}

/** Demo mode (example teams), every chain read refused except the network check. */
async function demo(page: Page) {
  await page.route("**/chain/**", (r) => (new URL(r.request().url()).pathname === "/chain/genesis" ? r.fulfill({ json: { network_magic: 1 } }) : r.fulfill({ status: 404, json: {} })));
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await page.goto("/?demo=1");
}

const card = (page: Page, name: string) => page.getByTestId("payroll-card").filter({ hasText: name });
const openCard = (page: Page) => page.getByTestId("payroll-card").and(page.locator('[aria-pressed="true"]'));

// ---------------------------------------------------------------- A. Your payrolls

test("A. Your payrolls: a card per payroll says what it pays in, its balance, next payday and people; a click opens it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await demo(page);
  const bar = page.getByRole("navigation", { name: "Your payrolls" });
  await expect(bar.getByRole("heading", { name: "Your payrolls" })).toBeVisible();
  await expect(page.getByTestId("payroll-picker")).toHaveCount(0); // the hidden header picker is gone

  const north = card(page, "Northwind Studio");
  await expect(north).toContainText("pdUSD");
  await expect(north).toContainText("$8,676.00");
  await expect(north).toContainText(/Next payday \w{3}, \w{3} \d{1,2}/);
  await expect(north).toContainText("3 people");
  await expect(openCard(page)).toHaveAttribute("data-payroll", "Northwind Studio");

  const lake = card(page, "Lakeside Café");
  await expect(lake).toContainText("$5,210.00");
  await expect(lake).toContainText("4 people");
  await lake.click();
  await expect(openCard(page)).toHaveAttribute("data-payroll", "Lakeside Café");
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$5,210.00");
  await expect(page.getByTestId("team-name")).toHaveText("Lakeside Café");

  // From another tab, a card opens the Payroll tab.
  await page.getByRole("tab", { name: "Payment history" }).click();
  await north.click();
  await expect(page.getByRole("tab", { name: "Payroll" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$8,676.00");
  expect(errors).toEqual([]);
});

test("A. The last card starts a new payroll; while the form is open no payroll card is the open one", async ({ page }) => {
  await demo(page);
  const start = page.getByTestId("start-new-card");
  await expect(start).toHaveText(/\+ Start a new payroll/);
  await start.click();
  await expect(page.locator("#set-up").getByRole("heading", { name: "New payroll" })).toBeVisible();
  await expect(start).toHaveAttribute("aria-pressed", "true");
  await expect(openCard(page)).toHaveCount(0);
  await expect(page.getByTestId("team-name")).toHaveText("New payroll");
  await card(page, "Northwind Studio").click();
  await expect(page.locator("#set-up")).toHaveCount(0);
  await expect(openCard(page)).toHaveAttribute("data-payroll", "Northwind Studio");
});

test("A. Needs funds shows on the payroll that's short, and goes once it's funded, without a reload", async ({ page }) => {
  test.setTimeout(90_000);
  const { errors } = collectErrors(page);
  const a = potId("1e");
  const b = potId("2e");
  const { ledger } = await payrolls(page, [
    // Kai: $20 a week, two weeks earned, $5 in it: short.
    { id: a, name: "Demo Bakery", held: 5n * DOLLAR, payees: () => [{ address: KAI, amount: 20n * DOLLAR, start: Date.now() - 15 * DAY, period: 7 * DAY, claimed: 0n, end: null }] },
    // Rosa: $10 a week from yesterday, $500 in it: covered.
    { id: b, name: "Demo Studio", held: 500n * DOLLAR, payees: () => [{ address: ROSA, amount: 10n * DOLLAR, start: Date.now() - DAY, period: 7 * DAY, claimed: 0n, end: null }] },
  ]);
  const bakery = card(page, "Demo Bakery");
  const studio = card(page, "Demo Studio");
  await expect(bakery).toContainText("Needs funds", { timeout: 15_000 });
  await expect(bakery).toContainText("1 person");
  await expect(bakery).toContainText("$5.00");
  await expect(studio).toContainText("$500.00");
  await expect(studio).not.toContainText("Needs funds");

  await bakery.click();
  const funds = page.locator("#add-funds");
  await funds.locator("input").fill("100");
  await funds.getByRole("button", { name: "Add pdUSD" }).click();
  await expect(bakery).toContainText("$105.00", { timeout: 60_000 });
  await expect(bakery).not.toContainText("Needs funds");
  expect(ledger.submitted).toHaveLength(1);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("A. A payroll someone else created shows as its own card, labelled, and opens with its warning", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  await payrolls(page, [
    { id: potId("3e"), name: "Demo Bakery", held: 50n * DOLLAR, payees: () => [] },
    { id: potId("4e"), name: null, held: 70n * DOLLAR, payees: () => [{ address: KAI, amount: 20n * DOLLAR, start: Date.now() - DAY, period: 7 * DAY, claimed: 0n, end: null }] },
  ]);
  const other = card(page, "Someone added you as an approver");
  await expect(other).toContainText("$70.00", { timeout: 15_000 });
  await expect(card(page, "Demo Bakery")).toContainText("No one yet");
  await expect(card(page, "Demo Bakery")).toContainText("Nothing due");
  await other.click();
  await expect(page.getByText("You didn't create this payroll in this browser.")).toBeVisible();
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$70.00");
  expect(errors).toEqual([]);
});

test("A. On a phone the cards scroll sideways inside the bar, not the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await demo(page);
  const list = page.locator(".pbar-list");
  await expect(page.getByTestId("start-new-card")).toBeAttached();
  const tops = await page.locator(".pbar-list > li").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1); // one row
  expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

// ---------------------------------------------------------------- B. Manage

test("B. Manage on each team member: Stop pay lives in its panel, with the facts; Change pay is coming soon; one panel at a time; Esc closes", async ({ page }) => {
  await demo(page);
  const members = page.locator("section.card", { has: page.getByRole("heading", { name: "Team members" }) });
  await expect(members.getByRole("button", { name: /^Manage / })).toHaveCount(3);
  await expect(members.getByRole("button", { name: "Stop pay" })).toHaveCount(0); // nothing to hunt for in the rows

  const alexBtn = members.getByRole("button", { name: "Manage Alex Rivera" });
  await expect(alexBtn).toHaveAttribute("aria-expanded", "false");
  await alexBtn.click();
  await expect(alexBtn).toHaveAttribute("aria-expanded", "true");
  const alex = page.getByRole("region", { name: "Manage Alex Rivera" });
  await expect(alex).toContainText("addr_test1qdemo0alex0rivera0example0only0a4rv"); // the whole wallet, to check with them
  await expect(alex).toContainText("$1,200.00 every");
  await expect(alex).toContainText("Paid to date");
  await expect(alex).toContainText("Ready to collect");
  await expect(alex.getByRole("button", { name: "Stop pay" })).toBeEnabled();
  await expect(alex).toContainText("Ends Alex's pay from today.");
  await expect(alex.getByRole("button", { name: "Change pay" })).toBeDisabled();
  await expect(alex.getByTestId("change-pay-note")).toHaveText(/Coming soon\s*For now: stop their pay here, then add them again under Add a team member at the new amount\./);

  // Another person's Manage closes Alex's.
  await members.getByRole("button", { name: "Manage Sam Chen" }).click();
  await expect(alex).toHaveCount(0);
  const sam = page.getByRole("region", { name: "Manage Sam Chen" });
  await expect(sam).toBeVisible();
  // Esc closes it and puts you back on its Manage button.
  await sam.getByRole("button", { name: "Stop pay" }).focus();
  await page.keyboard.press("Escape");
  await expect(sam).toHaveCount(0);
  await expect(members.getByRole("button", { name: "Manage Sam Chen" })).toBeFocused();
  // Close, and Manage again, toggle it.
  await alexBtn.click();
  await alex.getByRole("button", { name: "Close" }).click();
  await expect(alex).toHaveCount(0);
});

test("B. Stop pay from the Manage panel: one payment, the panel says so, and Stop pay is gone from it", async ({ page }) => {
  test.setTimeout(90_000);
  const { errors } = collectErrors(page);
  const { ledger } = await payrolls(page, [
    { id: potId("5e"), name: "Demo Bakery", held: 200n * DOLLAR, payees: () => [{ address: KAI, amount: 20n * DOLLAR, start: Date.now() - 3 * DAY, period: 7 * DAY, claimed: 0n, end: null }] },
  ]);
  await page.getByRole("button", { name: "Manage Kai Brooks" }).click({ timeout: 15_000 });
  const kai = page.getByRole("region", { name: "Manage Kai Brooks" });
  await kai.getByRole("button", { name: "Stop pay" }).click();
  await expect(kai.getByTestId("tx-progress")).toBeVisible({ timeout: 30_000 });
  await expect(kai.locator(".notice-ok")).toContainText("Pay stopped for Kai Brooks.", { timeout: 60_000 });
  await expect(kai.getByRole("button", { name: "Stop pay" })).toHaveCount(0);
  await expect(kai).toContainText("Pay ends");
  await expect(kai).toContainText("Pay stopped. Kai keeps the pay periods they completed.");
  await expect(page.locator("table.data tr", { has: page.locator(".member-name", { hasText: "Kai Brooks" }) }).locator(".chip")).toHaveText(/Stopping|Pay stopped/);
  expect(ledger.submitted).toHaveLength(1);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("B. Once someone's pay has stopped and they've collected, Remove is in their Manage panel", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  await payrolls(page, [
    {
      id: potId("6e"),
      name: "Demo Bakery",
      held: 200n * DOLLAR,
      payees: () => [
        // Rosa: started 3 days before her stop, a week's period: nothing earned, nothing owed.
        { address: ROSA, amount: 10n * DOLLAR, start: Date.now() - 5 * DAY, period: 7 * DAY, claimed: 0n, end: Date.now() - 2 * DAY },
        { address: KAI, amount: 20n * DOLLAR, start: Date.now() - DAY, period: 7 * DAY, claimed: 0n, end: null },
      ],
    },
  ]);
  await page.getByRole("button", { name: "Manage Rosa Diaz" }).click({ timeout: 15_000 });
  const rosa = page.getByRole("region", { name: "Manage Rosa Diaz" });
  await expect(rosa.getByRole("button", { name: "Remove" })).toBeEnabled();
  await expect(rosa).toContainText("Takes Rosa off this payroll.");
  await expect(rosa.getByRole("button", { name: "Stop pay" })).toHaveCount(0);
  expect(errors).toEqual([]);
});
