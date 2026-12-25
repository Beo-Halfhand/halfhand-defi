// The bot walk-through: the BUILT app on a local Yaci devnet, real
// transactions, every step through the screens a person uses. Throwaway keys
// only; never preprod (see e2e/devnet/devnet.ts and playwright.devnet.config.ts).
//
// Northwind Studio: an approver sets up the payroll with a second approver and
// two team members started in the past (setup allows back pay, so pay is
// already earned: a devnet's clock can't be moved forward), adds a third later,
// adds funds, a member collects, both sides and the records update, a member's
// pay is stopped and they still collect what they earned, the balance runs
// short, and one send is held back until the confirm timeout: the buttons stay
// off, the message is plain, and the app settles it on its own.
import { expect, test } from "@playwright/test";

import { Bot, daysAgo, devnetFile, dollars } from "./devnet/bot";
import { giveDollars } from "./devnet/devnet";

test.skip(() => process.env.BOT_SKIP === "1", "no local devnet running");

test("bot walk-through: Northwind Studio on a local devnet", async ({ page }) => {
  const bot = new Bot(page, "walkthrough");
  const dev = devnetFile();
  await bot.start();

  // Outside the screens: throwaway wallets with devnet ADA, and test dollars for the approver.
  await bot.step("make throwaway wallets, fund them from the devnet faucet, mint 10,000 test dollars to the approver", async () => {
    for (const w of ["approver", "approver2", "alex", "sam", "priya"]) await bot.wallets.make(w, w === "approver" ? 500 : 50);
    await giveDollars(dev, bot.wallets.address("approver"), 10_000n);
  }, "not through the screens: a wallet app and a faucet do this for a real user");

  await bot.step("open the app: local devnet badge, sign-in card", async () => {
    await page.goto("/");
    await expect(page.getByText("Local devnet", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sign in with your wallet" })).toBeVisible();
  });

  await bot.step("sign in as the approver", () => bot.connect("approver"));

  await bot.step("set up Northwind Studio: 2 approvers; Alex $1,200 weekly from 8 days ago, Sam $2,400 every two weeks from 20 days ago", async () => {
    await bot.setUp({
      team: "Northwind Studio",
      approvers: ["approver", "approver2"],
      members: [
        { name: "Alex Rivera", wallet: "alex", amount: "1200", freq: "weekly", start: daysAgo(8) },
        { name: "Sam Chen", wallet: "sam", amount: "2400", freq: "two-weekly", start: daysAgo(20) },
      ],
    });
    await expect(page.getByTestId("team-name")).toHaveText("Northwind Studio");
    expect(await bot.tile("tile-owed")).toBe("$3,600.00");
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$0.00", { timeout: 30_000 });
    await expect(page.getByTestId("strip")).toContainText("Add funds");
  });

  await bot.step("wrong address: Add a team member refuses it in plain words, nothing is sent", async () => {
    const card = await bot.addMember({ name: "Typo Person", address: "addr_test1qqq-not-an-address", amount: "500", freq: "weekly" });
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add / }).click();
    await expect(card.getByText("Paste their wallet address. Ask them for it; it starts with addr_test1.")).toBeVisible();
    expect(bot.bridge.submits.length).toBe(before);
  });

  await bot.step("add Priya later: $3,000 monthly from today, with the review line and the 30-day warning before signing", async () => {
    const card = await bot.addMember({ name: "Priya Nair", wallet: "priya", amount: "3000", freq: "monthly" });
    await expect(card.locator(".review")).toContainText("Priya Nair");
    await expect(card.getByText(/covers less than 30 days of pay/)).toBeVisible();
    await bot.submitAddMember();
    await expect(bot.memberRow("Priya Nair")).toBeVisible();
  });

  await bot.step("add funds: $9,000", async () => {
    await bot.addFunds("9000");
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$9,000.00", { timeout: 30_000 });
  });

  await bot.step("Alex signs in on their own wallet: $1,200 ready, collects it; their screen updates", async () => {
    await bot.connect("alex");
    const card = await bot.myPay();
    await expect(card.locator(".ready strong")).toHaveText("$1,200.00");
    await bot.collect();
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
    await expect(page.getByTestId("tile-paid-me").locator(".tile-value")).toHaveText("$1,200.00");
  });

  await bot.step("the approver's side updates: paid to date $1,200, balance less pay and the 0.5% fee", async () => {
    await bot.connect("approver");
    await bot.tab("Payroll");
    await expect(page.getByTestId("tile-paid").locator(".tile-value")).toHaveText("$1,200.00", { timeout: 30_000 });
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$7,794.00", { timeout: 30_000 });
    await expect(bot.memberRow("Alex Rivera")).toContainText("$1,200.00");
  });

  await bot.step("records: the history row and the CSV export", async () => {
    const csv = await bot.exportCsv();
    await expect(page.locator("table.data tbody tr", { hasText: "Alex Rivera" }).first()).toContainText("$1,200.00");
    const lines = csv.trim().split(/\r?\n/);
    expect(lines[0]).toBe("date,time,utcOffset,type,what,payroll,member,memberWallet,amount,fee,currency,transaction,receipt");
    // Dates in the viewer's local time, with the offset.
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2},\d{2}:\d{2},[+-]\d{2}:\d{2},/);
    const alex = lines.find((l) => l.includes("Alex Rivera") && l.includes("Collected pay"));
    expect(alex, csv).toBeTruthy();
    expect(alex).toContain("1200.00");
    expect(alex).toContain("6.00");
    expect(lines.some((l) => l.includes("Added funds") && l.includes("9000.00"))).toBe(true);
    bot.save({ csv });
  });

  await bot.step("Sam leaves: Stop pay", async () => {
    await bot.tab("Payroll");
    await bot.stopPay("Sam Chen");
    await expect(bot.memberRow("Sam Chen").locator(".chip")).toHaveText(/Pay stopped|Stopping/);
  });

  await bot.step("Sam still collects what they earned before leaving ($2,400)", async () => {
    await bot.connect("sam");
    const card = await bot.myPay();
    await expect(card.locator(".ready strong")).toHaveText("$2,400.00");
    await bot.collect();
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
  });

  await bot.step("run the balance short: add Jordan at $20,000 weekly; warned, not blocked; strip and Upcoming say short", async () => {
    await bot.connect("approver");
    await bot.tab("Payroll");
    await bot.wallets.make("jordan", 20);
    const card = await bot.addMember({ name: "Jordan Lee", wallet: "jordan", amount: "20000", freq: "weekly" });
    await expect(card.getByText(/covers less than 30 days of pay/)).toBeVisible();
    await bot.submitAddMember();
    await expect(page.getByTestId("strip")).toContainText(/short \$[0-9,]+\.[0-9]{2} by /i);
    await expect(page.getByText(/^Runs out /).first()).toBeVisible();
    await expect(page.locator("#add-funds")).toContainText(/add \$[0-9,.]+ to cover that payday/);
  });

  await bot.step("forced confirm timeout: a send that never reaches the network keeps the money buttons off, says so plainly, then settles", async () => {
    const balance = await bot.tile("tile-balance");
    bot.bridge.holdSubmits = true;
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("100");
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
    // Mesh waits 2 minutes for the block, then the app treats it as unclear.
    await expect(card.locator(".notice-error")).toHaveText(/The network hasn't recorded this payment yet, after two minutes\. It may still go through\./, { timeout: 180_000 });
    await expect(page.getByText(/Checking whether the network recorded your last payment/)).toBeVisible();
    const alexPanel = await bot.manage("Alex Rivera");
    for (const b of [card.getByRole("button", { name: "Checking the network…" }), page.locator("#add-member").getByRole("button", { name: "Checking the network…" }), alexPanel.getByRole("button", { name: "Checking the network…" })]) {
      await expect(b).toBeDisabled();
    }
    // Meanwhile the notice says how long it can take. A devnet build's window is 2 minutes (lib/txWindow.ts:
    // the devnet can't place a time 10 minutes ahead), so: the window, its margin and two reads, 4 minutes.
    await expect(page.getByText(/until PayDay can tell \(this can take up to 4 minutes\)/)).toBeVisible();
    // Nothing was sent, so its time window closes and the app says it didn't go through.
    await expect(page.getByText(/Your last payment didn't go through/)).toBeVisible({ timeout: 300_000 });
    await expect(card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ })).toBeEnabled();
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(balance, { timeout: 30_000 });
    bot.bridge.holdSubmits = false;
  }, "the bridge answers the submit but never passes it to the devnet");

  await bot.step("after the timeout: adding funds works again ($100)", async () => {
    const before = dollars(await bot.tile("tile-balance"))!;
    await bot.addFunds("100");
    expect(dollars(await bot.tile("tile-balance"))).toBeCloseTo(before + 100, 2);
  });

  await bot.step("no console errors, no devnet errors", async () => {
    expect(bot.consoleErrors).toEqual([]);
    expect(bot.bridge.errors).toEqual([]);
  });
  bot.save();
});
