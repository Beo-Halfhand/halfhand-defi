// The built app loads, renders and runs without a single console error.
//
// Runs against dist/ (see playwright.config.ts), never the dev server: on
// 12-10 dev worked while the production bundle threw "Class extends value
// undefined" at load (a circular CommonJS require reordered by Rollup) and
// rendered an empty #root. Every test here fails on that.
//
// Hermetic: the page's /chain and /faucet calls are answered here, so no
// provider key is used and an outage elsewhere can't fail the build check.
// The stub wallet reads but refuses to sign; nothing is ever sent.
import { expect, test, type Page } from "@playwright/test";

import { answerServer, collectErrors, stubWallet } from "./stubs";

async function expectRendered(page: Page, errors: string[]) {
  // The message carries the page's own errors, so a blank page says why.
  await expect(page.locator("#root"), `blank page; errors: ${errors.join(" | ") || "none"}`).not.toBeEmpty();
  await expect(page.getByRole("img", { name: "PayDay" }).first()).toBeVisible();
}

test("front door renders and every tab opens, with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.goto("/");
  await expectRendered(page, errors);
  await expect(page.getByRole("heading", { name: "Sign in with your wallet" })).toBeVisible();
  await expect(page.getByText("Your wallet is your sign-in").first()).toBeVisible();
  // Both wallets we tested by hand are named, in the sign-in card and in How PayDay works.
  await expect(page.locator(".wallet-card")).toContainText("before anything is paid. Tested with Lace and 1AM.");
  await expect(page.locator("details.how")).toContainText("your wallet (we've tested Lace and 1AM) asks you before anything is sent.");
  await expect(page.getByRole("heading", { name: "Set up payroll" })).toBeVisible();
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByText("Connect the wallet you get paid to")).toBeVisible();
  await page.getByRole("tab", { name: "Payment history" }).click();
  await expect(page.getByText("No payments yet.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("example data (?demo) renders on every tab, with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.goto("/?demo");
  await expectRendered(page, errors);
  // Two example teams: the Your payrolls bar names them (never an address) and switches the screen.
  const cards = page.getByTestId("payroll-card");
  await expect(cards.locator(".pcard-name")).toHaveText(["Northwind Studio", "Lakeside Café"]);
  await expect(cards.and(page.locator('[aria-pressed="true"]'))).toHaveAttribute("data-payroll", "Northwind Studio");
  await expect(page.getByTestId("tile-balance")).toContainText("$8,676.00");
  await expect(page.getByRole("heading", { name: "Upcoming" })).toBeVisible();
  await cards.filter({ hasText: "Lakeside Café" }).click();
  await expect(page.getByTestId("tile-balance")).toContainText("$5,210.00");
  await expect(page.getByTestId("new-payroll")).toBeVisible();
  // My pay: Alex is on both, each with its own Collect.
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByTestId("pay-card")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Collect from Northwind Studio" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Collect from Lakeside Café" })).toBeEnabled();
  await page.getByRole("tab", { name: "Payment history" }).click();
  await expect(page.getByText("Alex Rivera", { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a wallet signs in: its address in the header, its chain balance, setup prefilled with (you), no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await answerServer(page);
  await page.addInitScript(stubWallet);
  await page.goto("/");
  await expectRendered(page, errors);
  await expect(page.getByText("Your wallet is your sign-in. Connect it above")).toBeVisible();
  await page.getByRole("button", { name: "Stub wallet" }).click();
  await expect(page.getByText("Signed in with your wallet")).toBeVisible();

  // Header: which account is connected, in short form (Lace may not switch it; 12-10).
  const chip = page.getByTestId("header-address");
  await expect(chip).toHaveText(/^addr_test1v.…[a-z0-9]{4}$/);
  const full = (await chip.getAttribute("title"))!;
  expect(full.startsWith("addr_test1v")).toBe(true);
  await expect(page.getByTestId("wallet-balance")).toContainText("1,000 tADA");
  // Wallet-neutral: the help names no one wallet (hand test 12-12, signed in with 1AM).
  const help = page.locator(".help").first();
  await expect(help).toHaveText("Help: to switch accounts, remove this site from your wallet's connected sites, then connect again and pick the other account.");
  await expect(page.getByText(/Lace → Settings|Authorized DApps/)).toHaveCount(0);
  // The set-up form says who signs, in plain words.
  await expect(page.getByText("Your wallet signs each step. Nothing is sent without your wallet's approval.")).toBeVisible();
  await expect(page.getByText(/shows the details and asks you to sign/)).toHaveCount(0);

  // Setup: the approver box starts with you, marked (you).
  await expect(page.getByRole("textbox", { name: /^Approvers/ })).toHaveValue(full);
  await expect(page.getByTestId("approver-preview")).toHaveText(`${full.slice(0, 12)}…${full.slice(-4)} (you)`);
  await expect(page.getByRole("button", { name: "+ Add me" })).toHaveCount(0);

  // My pay: this wallet isn't on any payroll, said plainly, with how to switch accounts.
  await page.getByRole("tab", { name: "My pay" }).click();
  await expect(page.getByTestId("not-on-payroll")).toContainText("This wallet isn't on a payroll yet. Ask your team to add this address:");
  await expect(page.getByTestId("not-on-payroll")).toContainText(full);
  await expect(page.getByRole("button", { name: "Copy address" })).toBeVisible();
  await expect(page.locator("section.card").last().getByText("remove this site from your wallet's connected sites")).toBeVisible();
  expect(errors).toEqual([]);
});
