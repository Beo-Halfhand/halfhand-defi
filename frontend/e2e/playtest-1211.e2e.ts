// Hand test 12-11, the
// front-end fixes, each checked in the built app:
//  1. BUG 4: after a confirmed action the payroll AND the wallet are read again
//     (the provider's index can trail the block), with "Updated … · Refresh".
//  2. While a transaction confirms: a moving bar and "Waiting for the network".
//  3. "+ New payroll" is easy to find: a clear header button, and "Start
//     another payroll" in the page itself.
//  4. Sign-in: one button per wallet (1AM showed twice); "Tested with Lace and 1AM."
//  5. Add funds names the currency, and says how to pay in another.
//  6. Placeholders read as examples ("e.g."), not as filled values.
//  7. "Monthly pays every 30 days" only under Monthly; "Nothing due" when no one is scheduled.
//  8. The logo's tails are a second colour, not blue on blue.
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
const POT_ID = record.pot.policyId + "1d".repeat(32);

/** A pdUSD payroll with `payees` and `held` dollars, and a wallet holding $100 pdUSD and 60 tADA. */
async function pdusdPayroll(page: Page, opts: { payees: "two" | "none"; held: bigint; landAfterMs?: number; walletLagMs?: number }) {
  const ledger = new FakeLedger(opts.landAfterMs ?? 4_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  const kai = serializeAddressObj(pubKeyAddress("44".repeat(28)), 0); // made up
  const datum: PotDatum = {
    team: { members: [deserializeAddress(me).pubKeyHash], threshold: 1 },
    unit: { policy: pdusd.policyId, name: pdusd.assetNameHex },
    payees:
      opts.payees === "two"
        ? [
            { address: me, amount: 10n * DOLLAR, start: Date.now() - 2 * DAY, period: 7 * DAY, claimed: 0n, end: null },
            { address: kai, amount: 20n * DOLLAR, start: Date.now() - 3 * DAY, period: 7 * DAY, claimed: 0n, end: null },
          ]
        : [],
  };
  ledger.add({
    address: record.pot.address,
    tx_hash: "d1".repeat(32),
    output_index: 0,
    amount: [{ unit: "lovelace", quantity: "2198100" }, { unit: pdusd.unit, quantity: String(opts.held) }, { unit: POT_ID, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
  ledger.add({ address: me, tx_hash: "d2".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: me, tx_hash: "d2".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "55000000" }, { unit: pdusd.unit, quantity: String(100n * DOLLAR) }], inline_datum: null });
  if (opts.walletLagMs) ledger.readLag.set(me, opts.walletLagMs);
  await ledger.serve(page);
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, wallet, me);
  await page.addInitScript(
    ([id, addr, k]) => {
      localStorage.setItem("payday.payrollNames", JSON.stringify({ [id]: "Demo Bakery" }));
      localStorage.setItem("payday.names", JSON.stringify({ [addr]: "Me", [k]: "Kai Brooks" }));
    },
    [POT_ID, me, kai],
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  return { ledger, me };
}

/** Demo mode (example team), every chain read refused except the network check. */
async function demo(page: Page, path = "/?demo=1") {
  await page.route("**/chain/**", (r) => (new URL(r.request().url()).pathname === "/chain/genesis" ? r.fulfill({ json: { network_magic: 1 } }) : r.fulfill({ status: 404, json: {} })));
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await page.goto(path);
}

test("1. BUG 4: after a confirmed Add funds, the Balance tile and the Signed-in line both update without a reload, though the wallet's reads trail the block", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  const { ledger } = await pdusdPayroll(page, { payees: "two", held: 199_500_000n, landAfterMs: 3_000, walletLagMs: 8_000 });
  const tile = page.getByTestId("tile-balance").locator(".tile-value");
  const signedIn = page.getByTestId("wallet-balance");
  await expect(tile).toHaveText("$199.50", { timeout: 15_000 });
  await expect(signedIn).toContainText("$100.00 pdUSD");
  const funds = page.locator("#add-funds");
  await funds.locator("input").fill("50");
  await funds.getByRole("button", { name: /^Add (funds|pdUSD)$/ }).click();
  await expect(tile).toHaveText("$249.50", { timeout: 60_000 });
  // The wallet's coins as the provider now has them: $50 pdUSD left, no page reload.
  await expect(signedIn).toContainText("$50.00 pdUSD", { timeout: 40_000 });
  expect(ledger.submitted).toHaveLength(1);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("2+5. Add funds names its currency; a moving progress line while it confirms, then \"Updated just now\"", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  // The provider answers the wallet's address with its old coins for 8 s after the block (the pot reads are current).
  const { ledger } = await pdusdPayroll(page, { payees: "two", held: 199_500_000n, landAfterMs: 5_000, walletLagMs: 8_000 });

  const tile = page.getByTestId("tile-balance").locator(".tile-value");
  const signedIn = page.getByTestId("wallet-balance");
  await expect(tile).toHaveText("$199.50", { timeout: 15_000 });
  await expect(signedIn).toContainText("$100.00 pdUSD");
  await expect(page.getByTestId("updated-line")).toContainText("Updated just now");

  // 5. The card says what it adds and how to pay in another currency.
  const funds = page.locator("#add-funds");
  await expect(funds.getByTestId("pays-in")).toHaveText("This payroll pays in pdUSD. To pay in another currency, start a new payroll.");
  await funds.locator("input").fill("50");
  await funds.getByRole("button", { name: "Add pdUSD" }).click();

  // 2. Sent, not yet recorded: a moving bar, what it's waiting for, and the time so far,
  // right under the button pressed (and at the top of the page).
  const progress = funds.getByTestId("tx-progress");
  await expect(progress).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("main > .notice").getByTestId("tx-progress")).toBeVisible();
  await expect(progress).toContainText("Waiting for the network, usually 20–60 s");
  await expect(progress.getByRole("progressbar")).toBeVisible();
  await expect(progress.locator(".progress-time")).toHaveText(/^\d+ s$/);
  const anim = await progress.locator(".progress-bar span").evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe("progress-slide");
  await funds.screenshot({ path: test.info().outputPath("after-confirming.png") });
  await page.locator("main > .notice").first().screenshot({ path: test.info().outputPath("after-confirming-top.png") });

  // 1. Recorded: the payroll's balance, and, once the provider catches up, the wallet's.
  await expect(tile).toHaveText("$249.50", { timeout: 60_000 });
  await expect(page.getByTestId("tx-progress")).toHaveCount(0);
  await expect(signedIn).toContainText("$50.00 pdUSD", { timeout: 40_000 });
  await expect(page.getByTestId("updated-line")).toContainText("Updated just now");
  expect(ledger.submitted).toHaveLength(1);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("1. Refresh on the tiles reads the payroll and the wallet again", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, me } = await pdusdPayroll(page, { payees: "two", held: 199_500_000n });
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$199.50", { timeout: 15_000 });
  // Money arrives from elsewhere (another approver funds it; someone sends this wallet dollars).
  const pot = ledger.at(record.pot.address).find((u) => u.amount.some((a) => a.unit === POT_ID))!;
  pot.amount = pot.amount.map((a) => (a.unit === pdusd.unit ? { ...a, quantity: String(300n * DOLLAR) } : a));
  ledger.add({ address: me, tx_hash: "d3".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: pdusd.unit, quantity: String(25n * DOLLAR) }], inline_datum: null });
  await page.getByTestId("updated-line").getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$300.00");
  await expect(page.getByTestId("wallet-balance")).toContainText("$125.00 pdUSD");
  expect(errors).toEqual([]);
});

test("7. Balance tile: Nothing due when no one is scheduled", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  await pdusdPayroll(page, { payees: "none", held: 200n * DOLLAR });
  const tile = page.getByTestId("tile-balance");
  await expect(tile.locator(".tile-value")).toHaveText("$200.00", { timeout: 15_000 });
  await expect(tile.locator(".tile-sub")).toHaveText("Nothing due");
  expect(errors).toEqual([]);
});

/** WCAG relative luminance and contrast of two "rgb(r, g, b)" colours. */
function lum(rgb: string) {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
function hue(rgb: string) {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

test("3. New payroll is easy to find: the header button stands out, and Start a new payroll is in the page", async ({ page }) => {
  await demo(page);
  const header = await page.locator("header.top").evaluate((el) => getComputedStyle(el).backgroundColor);
  const btn = page.getByTestId("new-payroll");
  const bg = await btn.evaluate((el) => getComputedStyle(el).backgroundColor);
  const fg = await btn.evaluate((el) => getComputedStyle(el).color);
  // Non-text contrast (WCAG 1.4.11): the button itself against the header, and its words against the button.
  expect(contrast(bg, header)).toBeGreaterThanOrEqual(3);
  expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);

  await expect(page.getByTestId("payroll-title")).toHaveText("Northwind Studio");
  // In the page itself: the last card of the Your payrolls bar.
  const another = page.getByRole("button", { name: /\+ Start a new payroll/ });
  await expect(another).toBeVisible();
  await another.click();
  await expect(page.locator("#set-up").getByRole("heading", { name: "New payroll" })).toBeVisible();
  await expect(page.locator('input[name="token"]').first()).toBeChecked();
});

test("4. Sign-in: one button per wallet (1AM under two keys shows once), and the copy says what's tested", async ({ page }) => {
  await page.addInitScript(() => {
    const icon = (c: string) => `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect fill='${c}' width='9' height='9'/%3E%3C/svg%3E`;
    const w = (name: string, i: string) => ({ name, icon: i, apiVersion: "0.1.0", enable: async () => Promise.reject(new Error("no")), isEnabled: async () => false });
    (window as unknown as { cardano: unknown }).cardano = { lace: w("lace", icon("blue")), eternl: w("eternl", icon("orange")), oneam: w("1AM", icon("black")), "1am": w("1AM", icon("black")) };
  });
  await page.route("**/chain/**", (r) => r.fulfill({ status: 404, json: {} }));
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await page.goto("/");
  const card = page.locator(".wallet-card");
  await expect(card.locator(".wallet-btn")).toHaveText(["lace", "eternl", "1AM"]);
  await expect(card).toContainText("Tested with Lace and 1AM.");
  await expect(card).not.toContainText("Tested with Lace.");
  await expect(card).not.toContainText("Eternl both work");
});

test("5. Add funds names each payroll's own currency", async ({ page }) => {
  await demo(page);
  const funds = page.locator("#add-funds");
  await expect(funds.getByRole("button", { name: "Add pdUSD" })).toBeVisible();
  await expect(funds.getByTestId("pays-in")).toContainText("This payroll pays in pdUSD.");
  // The second example team pays in USDM when this build offers it.
  await page.getByTestId("payroll-card").filter({ hasText: "Lakeside Café" }).click();
  const usdm = (await funds.getByTestId("pays-in").textContent())!.match(/pays in (\S+)\./)![1];
  await expect(funds.getByRole("button", { name: `Add ${usdm}` })).toBeVisible();
  await funds.getByRole("button", { name: "start a new payroll" }).click();
  await expect(page.locator("#set-up").getByRole("heading", { name: "New payroll" })).toBeVisible();
});

test("6. Placeholders read as examples: they start with e.g., in a lighter italic", async ({ page }) => {
  await demo(page);
  let n = 0;
  const check = async (card: string) => {
    for (const el of await page.locator(`${card} input[placeholder]`).all()) {
      const ph = (await el.getAttribute("placeholder"))!;
      if (ph.startsWith("addr_test1") || ph === "YYYY-MM-DD") continue; // formats, not example values
      expect(ph, `placeholder "${ph}" in ${card}`).toMatch(/^e\.g\. /);
      n++;
    }
  };
  await check("#add-member"); // name, pay
  await check("#add-funds"); // amount
  await page.getByTestId("new-payroll").click();
  await page.locator("#set-up").getByRole("button", { name: "+ Add a team member" }).click();
  await check("#set-up"); // team name, a person's name and pay
  expect(n).toBe(6);
  const name = page.locator("#set-up input[placeholder^='e.g.']").first();
  const style = await name.evaluate((el) => {
    const p = getComputedStyle(el, "::placeholder");
    return { ph: p.color, italic: p.fontStyle, ink: getComputedStyle(el).color };
  });
  expect(style.italic).toBe("italic");
  expect(lum(style.ph)).toBeGreaterThan(lum(style.ink) + 0.25); // clearly lighter than typed text
});

test("7. 'Monthly pays every 30 days' shows only under Monthly", async ({ page }) => {
  await demo(page);
  const card = page.locator("#add-member");
  await expect(card.getByRole("radio", { name: "Weekly" })).toBeChecked();
  await expect(card.getByText("Monthly pays every 30 days.")).toHaveCount(0);
  await card.locator("label", { hasText: "Monthly" }).click();
  await expect(card.getByText("Monthly pays every 30 days.")).toBeVisible();
  await card.locator("label", { hasText: "Every two weeks" }).click();
  await expect(card.getByText("Monthly pays every 30 days.")).toHaveCount(0);
});

test("8. Logo: the tails are a second colour against the blue header, not blue on blue", async ({ page }) => {
  await demo(page);
  const header = await page.locator("header.top").evaluate((el) => getComputedStyle(el).backgroundColor);
  const tail = await page.locator("header .wordmark path[style]").first().evaluate((el) => getComputedStyle(el).stroke);
  const d = Math.abs(hue(tail) - hue(header));
  expect(Math.min(d, 360 - d)).toBeGreaterThanOrEqual(90);
  expect(contrast(tail, header)).toBeGreaterThanOrEqual(4.5);
});
