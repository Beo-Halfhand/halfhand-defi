// The chaos pass: what people actually do. Double-clicks on money buttons, a
// reload while a payment confirms, the wallet switching accounts behind the
// app's back, disconnecting during a confirm, and a brand-new member wallet
// with almost no ADA. Local devnet, real transactions, throwaway keys.
import { expect, test, type Page } from "@playwright/test";

import { Bot, daysAgo, devnetFile, dollars } from "./devnet/bot";
import { giveDollars, INDEXER } from "./devnet/devnet";

test.skip(() => process.env.BOT_SKIP === "1", "no local devnet running");

/** An approver's payroll with Alex ($100 weekly from 8 days ago: $100 ready) and $1,000 in it. */
async function payroll(page: Page, run: string, alexAda = 20, alexBare = false) {
  const bot = new Bot(page, run);
  await bot.start();
  await bot.step("payroll with Alex ($100 ready) and $1,000", async () => {
    await bot.wallets.make("approver", 300);
    await bot.wallets.make("alex", alexAda, alexBare);
    await giveDollars(devnetFile(), bot.wallets.address("approver"), 2_000n);
    await page.goto("/");
    await bot.connect("approver");
    await bot.setUp({ team: `Chaos ${run}`, approvers: ["approver"], members: [{ name: "Alex Rivera", wallet: "alex", amount: "100", freq: "weekly", start: daysAgo(8) }] });
    await bot.addFunds("1000");
  });
  return bot;
}

const sent = (bot: Bot, from: number) => bot.bridge.submits.slice(from).filter((s) => !s.held);

test("chaos: double-click Add funds sends one payment", async ({ page }) => {
  const bot = await payroll(page, "chaos-double-fund");
  await bot.step("double-click Add funds ($50)", async () => {
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("50");
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).dblclick();
    await bot.settle(card);
    expect(sent(bot, before)).toHaveLength(1);
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,050.00", { timeout: 30_000 });
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("chaos: Add funds, the answer gets lost: the page finds it, and one more press adds nothing", async ({ page }) => {
  const bot = await payroll(page, "chaos-lost-answer");
  await bot.step("Add funds ($60): it is sent, the page never hears so, somebody presses again", async () => {
    const card = page.locator("#add-funds");
    const box = card.getByRole("textbox", { name: /^Amount/ });
    const button = card.locator("button.btn-primary");
    let sentRound = 0; // these go around the bridge: count them here
    await page.route("**/chain/tx/submit", async (r) => {
      sentRound++;
      await fetch(`${INDEXER}tx/submit`, { method: "POST", headers: { "Content-Type": "application/cbor" }, body: r.request().postDataBuffer() as unknown as BodyInit });
      await r.abort("connectionreset");
    });
    await box.fill("60");
    await button.click();
    await expect(page.getByText("Your last payment went through")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,060.00", { timeout: 60_000 });
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await expect(box).toHaveValue("");
    await expect(card.locator(".notice-error")).toHaveCount(0);
    await button.click();
    await expect(card.locator(".field-error")).toBeVisible();
    await page.waitForTimeout(10_000);
    expect(sentRound).toBe(1);
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,060.00");
  });
  expect(bot.consoleErrors.filter((e) => !/Failed to load resource: net::ERR_CONNECTION_RESET/.test(e))).toEqual([]);
});

test("chaos: double-click Collect my pay collects once", async ({ page }) => {
  const bot = await payroll(page, "chaos-double-collect");
  await bot.step("Alex double-clicks Collect my pay", async () => {
    await bot.connect("alex");
    const card = await bot.myPay();
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: "Collect my pay" }).dblclick();
    await bot.settle(card);
    expect(sent(bot, before)).toHaveLength(1);
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
    await expect(page.getByTestId("tile-paid-me").locator(".tile-value")).toHaveText("$100.00");
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("chaos: reload while a payment confirms keeps the money buttons off until it lands", async ({ page }) => {
  const bot = await payroll(page, "chaos-reload");
  await bot.step("Add funds ($75), reload during Confirming on chain…", async () => {
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("75");
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
    await expect(page.getByRole("button", { name: "Confirming on chain…", exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await page.reload();
    // The wallet reconnect isn't automatic: connect again, as a person would.
    await bot.connect("approver");
    // Right after the reload the payment may still be on its way: the buttons must not invite a second one.
    const add = page.locator("#add-funds").getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$|Confirming on chain…|Checking the network…/ });
    const balanceNow = await bot.tile("tile-balance").catch(() => "");
    if (balanceNow !== "$1,075.00") await expect(add).toBeDisabled();
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,075.00", { timeout: 90_000 });
    await expect(page.locator("#add-funds").getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ })).toBeEnabled({ timeout: 60_000 });
    expect(sent(bot, before)).toHaveLength(1);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("chaos: the wallet switches accounts behind the app's back", async ({ page }) => {
  const bot = await payroll(page, "chaos-switch");
  await bot.step("the wallet now signs as Alex; the app still shows the approver; Add funds ($10)", async () => {
    bot.wallets.use("alex"); // like switching accounts in Lace without reconnecting
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("10");
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
    await expect(card.locator(".notice-error")).toContainText(/switched accounts/i, { timeout: 30_000 });
    expect(sent(bot, before)).toHaveLength(0);
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,000.00", { timeout: 30_000 });
  });
  await bot.step("Stop pay while the wallet signs as Alex: refused plainly, nothing sent", async () => {
    const before = bot.bridge.submits.length;
    await (await bot.manage("Alex Rivera")).getByRole("button", { name: "Stop pay" }).click();
    await expect(page.locator("table.data .notice-error")).toContainText(/switched accounts/i, { timeout: 30_000 });
    expect(sent(bot, before)).toHaveLength(0);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("chaos: disconnect during a confirm", async ({ page }) => {
  const bot = await payroll(page, "chaos-disconnect");
  await bot.step("Add funds ($25), Disconnect while it confirms, connect again", async () => {
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("25");
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
    await expect(page.getByRole("button", { name: "Confirming on chain…", exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await bot.connect("approver");
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,025.00", { timeout: 90_000 });
    await expect(page.locator("#add-funds").getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ })).toBeEnabled({ timeout: 60_000 });
    expect(sent(bot, before)).toHaveLength(1);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("chaos: a new member wallet with 2 tADA tries to collect", async ({ page }) => {
  const bot = await payroll(page, "chaos-low-ada", 2, true);
  await bot.step("Alex (2 tADA, one coin) opens My pay: told before pressing; pressing anyway gives a plain message", async () => {
    await bot.connect("alex");
    const card = await bot.myPay();
    await expect(card.locator(".ready strong")).toHaveText("$100.00");
    await expect(card.getByText(/needs (about|at least) [0-9]+ tADA/)).toBeVisible();
    const btn = card.getByRole("button", { name: "Collect my pay" });
    if (await btn.isEnabled()) {
      await btn.click();
      await expect(card.locator(".notice-error")).toBeVisible({ timeout: 60_000 });
      const text = await card.locator(".notice-error").innerText();
      expect(text).not.toMatch(/undefined|\[object|TxBuildError|lovelace/);
      bot.save({ lowAdaMessage: text });
    }
  });
  expect(bot.consoleErrors).toEqual([]);
});

void dollars;
