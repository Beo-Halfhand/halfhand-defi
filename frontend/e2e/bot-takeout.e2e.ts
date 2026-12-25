// "Take money out" on a local devnet: real transactions, a real node deciding,
// throwaway keys. 25 runs in six groups, one payroll per group. Run it with
//   just -f frontend/Justfile test-takeout
// (it needs a devnet, like the other bots). What each run saw is written to
// test-results-devnet/bot/takeout-*/log.json.
import { MeshWallet, YaciProvider } from "@meshsdk/core";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { PaydayContract } from "../../off-chain/src/payday/contract.js";
import type { PotDatum } from "../../off-chain/src/payday/data.js";
import { Bot, daysAgo, devnetFile, dollars } from "./devnet/bot";
import { ADMIN, DOLLAR, giveDollars, INDEXER, meshNetwork } from "./devnet/devnet";

test.skip(() => process.env.BOT_SKIP === "1", "no local devnet running");

/** Nothing on a page may keep the bot waiting longer than this (it once hung 20 minutes on a card that wasn't there). */
const STUCK_MS = 60_000;
const card = (p: Page) => p.getByTestId("take-out");
const box = (p: Page) => card(p).getByRole("textbox", { name: /^Amount/ });
const button = (p: Page) => card(p).locator("button.btn-primary");
const sent = (bot: Bot, from: number) => bot.bridge.submits.slice(from).filter((s) => !s.held && s.status < 400);
const provider = () => new YaciProvider(INDEXER, ADMIN);

/** A payroll with $1,000: Alex and Priya, $100 a week from 8 days ago ($100 each to collect). Approvers: lead and second. */
async function payroll(page: Page, group: string, held = "1000") {
  page.setDefaultTimeout(STUCK_MS);
  const bot = new Bot(page, `takeout-${group}`);
  await bot.start();
  await bot.step(`payroll with $${held}, $200 of it earned`, async () => {
    await bot.wallets.make("lead", 400);
    await bot.wallets.make("second", 100);
    await bot.wallets.make("alex", 60);
    await bot.wallets.addressOnly("priya");
    await giveDollars(devnetFile(), bot.wallets.address("lead"), 3_000n);
    await page.goto("/");
    await bot.connect("lead");
    await bot.setUp({
      team: `Takeout ${group}`,
      approvers: ["lead", "second"],
      members: ["Alex Rivera", "Priya Nair"].map((name) => ({ name, wallet: name.split(" ")[0].toLowerCase(), amount: "100", freq: "weekly" as const, start: daysAgo(8) })),
    });
    await bot.addFunds(held);
    await expect(card(page).getByTestId("free-now")).toContainText(`$${Number(held) - 210}.00`);
  });
  return bot;
}
/** Connect as an approver whose browser didn't create the payroll: the app opens none by itself, they pick it. */
async function openAs(bot: Bot, who: string) {
  await bot.connect(who);
  await bot.page.getByTestId("payroll-card").first().click();
  await expect(bot.page.getByTestId("payroll-title")).toHaveText("Someone added you as an approver");
  await expect(card(bot.page)).toBeVisible();
}
/** A second browser page on the same devnet, with the same throwaway wallets. */
async function another(browser: Browser, first: Bot, run: string, who: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(STUCK_MS);
  const bot = new Bot(page, run);
  for (const [k, w] of first.wallets.all) bot.wallets.all.set(k, w);
  await bot.start();
  await page.goto("/");
  await openAs(bot, who);
  return bot;
}
const held = async (bot: Bot) => dollars(await bot.tile("tile-balance"));
async function balanceIs(bot: Bot, amount: string) {
  await expect(bot.page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(amount, { timeout: 60_000 });
}
/** Test dollars in a wallet, from the chain itself. */
async function purse(bot: Bot, who: string) {
  const all = await provider().fetchAddressUTxOs(bot.wallets.address(who));
  return all.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === devnetFile().dollarUnit)?.quantity ?? "0"), 0n);
}
async function take(bot: Bot, amount: string) {
  await box(bot.page).fill(amount);
  await button(bot.page).click();
  await bot.settle(card(bot.page));
  await expect(card(bot.page).locator(".notice-ok")).toContainText("is out of the payroll and in your wallet.");
}
/** With code instead of the app: the library's own limit taken away, only the contract is left to say no. */
async function byCode(bot: Bot, who: string, amount: bigint): Promise<string> {
  const dev = devnetFile();
  const p = provider();
  const wallet = new MeshWallet({ networkId: 0, fetcher: p, submitter: p, key: { type: "mnemonic", words: bot.wallets.all.get(who)!.words } });
  await wallet.init();
  const c = new PaydayContract({ provider: p, network: meshNetwork(dev.network), networkId: 0, wallet, record: dev.record } as never);
  const id = await openPot(bot);
  const pot = await c.pot(id);
  const x = c as unknown as { pot: () => Promise<unknown>; continuation: (p: unknown, d: PotDatum, v: Record<string, bigint>) => unknown };
  const real = x.continuation.bind(c);
  x.pot = async () => ({ ...pot, datum: { ...pot.datum, payees: [] } });
  x.continuation = (q, _d, v) => real(q, pot.datum, v);
  return c.withdraw(id, amount, bot.wallets.address(who)).then(
    () => "allowed",
    (e: { code?: string; message?: string }) => `${e.code} ${e.message}`,
  );
}
/** The payroll's id: the one pot whose approvers include this run's lead. */
async function openPot(bot: Bot): Promise<string> {
  const { record } = devnetFile();
  const { deserializeAddress } = await import("@meshsdk/core");
  const lead = deserializeAddress(bot.wallets.address("lead")).pubKeyHash;
  for (const u of await provider().fetchAddressUTxOs(record.pot.address)) {
    const nft = u.output.amount.find((a) => a.unit.startsWith(record.pot.policyId));
    if (nft && u.output.plutusData?.includes(lead)) return nft.unit;
  }
  throw new Error("the payroll isn't on the devnet");
}
const REFUSED = /^EVALUATION_FAILED spend: script evaluation failed: Spend/;

test("right: six ways that must work", async ({ page }) => {
  const bot = await payroll(page, "right");
  await bot.step("1 one dollar", async () => {
    const before = await purse(bot, "lead");
    await take(bot, "1");
    await balanceIs(bot, "$999.00");
    await expect.poll(async () => (await purse(bot, "lead")) - before, { timeout: 30_000 }).toBe(1n * DOLLAR);
  });
  await bot.step("2 dollars and cents", async () => {
    await take(bot, "250.50");
    await balanceIs(bot, "$748.50");
  });
  await bot.step("3 half the team collects, then the other half's pay still stays", async () => {
    await bot.connect("alex");
    await bot.collect();
    await bot.connect("lead");
    await bot.tab("Payroll");
    await balanceIs(bot, "$648.00"); // $100 and the 50 cent fee
    await expect(card(page).getByTestId("free-now")).toContainText("$543.00");
  });
  await bot.step("4 the other approver takes some: it goes to their own wallet", async () => {
    await bot.connect("second");
    await bot.tab("Payroll");
    await take(bot, "43");
    await balanceIs(bot, "$605.00");
    await expect.poll(() => purse(bot, "second"), { timeout: 30_000 }).toBe(43n * DOLLAR);
  });
  await bot.step("5 keep the next payday covered", async () => {
    await bot.connect("lead");
    await bot.tab("Payroll");
    const pick = card(page).getByRole("button", { name: /^Keep the next payday covered/ });
    const amount = dollars(await pick.innerText())!;
    expect(amount).toBeGreaterThan(100);
    await pick.click();
    await button(page).click();
    await bot.settle(card(page));
    await balanceIs(bot, `$${(605 - amount).toFixed(2)}`);
  });
  await bot.step("6 everything that's free; Payment history says where it went", async () => {
    await card(page).getByRole("button", { name: /^Everything that's free/ }).click();
    await button(page).click();
    await bot.settle(card(page));
    await balanceIs(bot, "$105.00");
    await expect(card(page).getByTestId("nothing-free")).toBeVisible();
    await bot.tab("Payment history");
    const second = bot.wallets.address("second");
    await expect(page.locator("table.data")).toContainText(`Moved money out to ${second.slice(0, 10)}`, { timeout: 60_000 });
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("wrong person: four", async ({ page }) => {
  const bot = await payroll(page, "wrong");
  await bot.wallets.make("stranger", 60);
  await bot.step("7 a stranger sees no payroll and no card", async () => {
    await bot.connect("stranger");
    await expect(page.getByRole("heading", { name: "Set up payroll" })).toBeVisible({ timeout: 30_000 });
    await expect(card(page)).toHaveCount(0);
  });
  await bot.step("8 a team member sees their pay, not the card", async () => {
    await bot.connect("alex");
    await bot.myPay();
    await bot.tab("Payroll");
    await expect(card(page)).toHaveCount(0);
  });
  await bot.step("9 both try with code: the contract refuses", async () => {
    for (const who of ["stranger", "alex"]) expect(await byCode(bot, who, 10n * DOLLAR)).toMatch(REFUSED);
    expect(await byCode(bot, "second", 10n * DOLLAR)).toBe("allowed"); // the same code, an approver
  });
  await bot.step("10 the wallet switches to a stranger behind the app's back", async () => {
    await bot.connect("lead");
    await bot.tab("Payroll");
    const before = bot.bridge.submits.length;
    bot.wallets.use("stranger");
    await box(page).fill("10");
    await button(page).click();
    await expect(card(page).locator(".notice-error")).toContainText(/switched accounts/i, { timeout: 30_000 });
    expect(bot.bridge.submits.length).toBe(before);
    await balanceIs(bot, "$1,000.00");
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("too much: four", async ({ page, browser }) => {
  const bot = await payroll(page, "toomuch");
  for (const [n, amount] of [["11", "790.01"], ["12", "999999999"]] as const)
    await bot.step(`${n} $${amount}: refused on the page`, async () => {
      const before = bot.bridge.submits.length;
      await box(page).fill(amount);
      await button(page).click();
      await expect(card(page).locator(".field-error")).toContainText("You can take out up to $790.00 right now.");
      expect(bot.bridge.submits.length).toBe(before);
    });
  await bot.step("13 with code: the exact limit is allowed, a millionth more isn't", async () => {
    expect(await byCode(bot, "lead", 790n * DOLLAR)).toBe("allowed");
    expect(await byCode(bot, "lead", 790n * DOLLAR + 1n)).toMatch(REFUSED);
  });
  await bot.step("14 fine when typed, too much when pressed: another approver took some meanwhile", async () => {
    const b2 = await another(browser, bot, "takeout-toomuch-2", "second");
    // The page reads the payroll again by itself for a minute after a payment. Hold those reads until the button is
    // pressed, so it surely still shows the old balance then.
    let letGo!: () => void;
    const pressed = new Promise<void>((r) => (letGo = r));
    await page.route("**/chain/**", async (r) => {
      await pressed;
      await r.fallback();
    });
    const before = bot.bridge.submits.length;
    await box(page).fill("700");
    await take(b2, "300");
    await b2.page.close();
    expect(await held(bot)).toBe(1_000);
    await button(page).click();
    letGo();
    await expect(card(page).locator(".notice-error")).toContainText("That's too much. You can take out up to $490.00 right now.", { timeout: 60_000 });
    expect(bot.bridge.submits.length).toBe(before);
    await balanceIs(bot, "$700.00"); // and the page shows it, without Refresh
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("twice at once: four", async ({ page, browser }) => {
  const bot = await payroll(page, "twice");
  await bot.step("15 a double click sends one", async () => {
    await box(page).fill("50");
    const before = bot.bridge.submits.length;
    await button(page).dblclick();
    await bot.settle(card(page));
    expect(sent(bot, before)).toHaveLength(1);
    await balanceIs(bot, "$950.00");
  });
  const b2 = await another(browser, bot, "takeout-twice-2", "second");
  for (const [n, amount, left] of [["16", 400, "$550.00"], ["17", 200, "$350.00"]] as const)
    await bot.step(`${n} two approvers press at the same moment ($${amount} each): one lands`, async () => {
      const both = [bot, b2];
      const before = both.map((b) => b.bridge.submits.length);
      for (const b of both) {
        await b.page.reload();
        if (b === bot) await b.connect("lead");
        else await openAs(b, "second");
        await box(b.page).fill(String(amount));
      }
      await Promise.all(both.map((b) => button(b.page).click()));
      const said = await Promise.all(
        both.map(async (b) => {
          const x = card(b.page).locator(".notice-ok, .notice-error").first();
          await expect(x).toBeVisible({ timeout: 90_000 });
          return x.innerText();
        }),
      );
      bot.save({ [`run${n}`]: said, submits2: b2.bridge.submits });
      expect(both.reduce((s, b, i) => s + sent(b, before[i]).length, 0)).toBe(1);
      expect(said.filter((t) => t.includes("in your wallet"))).toHaveLength(1);
      // Pressed at once, or a breath later: then the second is told before signing that the money is gone, or that the payroll changed.
      expect(said.filter((t) => /Someone else used this payroll at the same moment|That's too much|This payroll changed since the page last read it/.test(t))).toHaveLength(1);
      for (const b of both) await balanceIs(b, left);
    });
  await bot.step("18 an approver takes out while Alex collects: Alex is never short", async () => {
    await b2.connect("alex");
    const pay = await b2.myPay();
    await box(page).fill("100");
    await Promise.all([button(page).click(), pay.getByRole("button", { name: "Collect my pay" }).click()]);
    await expect(card(page).locator(".notice-ok, .notice-error").first()).toBeVisible({ timeout: 90_000 });
    await expect(pay.locator(".notice-ok, .notice-error").first()).toBeVisible({ timeout: 90_000 });
    if (await pay.locator(".notice-error").count()) {
      bot.save({ run18Alex: await pay.locator(".notice-error").innerText() });
      await b2.page.reload();
      await b2.connect("alex");
      await b2.collect();
    }
    await expect.poll(() => purse(bot, "alex"), { timeout: 60_000 }).toBe(100n * DOLLAR);
  });
  await b2.page.close();
  expect(bot.consoleErrors.filter((e) => !/status of (400|500|425)/.test(e))).toEqual([]);
});

test("closed halfway: four", async ({ page, context }) => {
  const bot = await payroll(page, "closed");
  let now = page;
  let cur = bot;
  /** (That the buttons are off meanwhile is checked in 22 and 25: this chain is too quick to see it in 19 and 20.) The same browser, a new tab: what was saved in it is still there. */
  const reopen = async (run: string) => {
    await now.close();
    now = await context.newPage();
    now.setDefaultTimeout(STUCK_MS);
    const b = new Bot(now, run);
    for (const [k, w] of bot.wallets.all) b.wallets.all.set(k, w);
    await b.start();
    await now.goto("/");
    await b.connect("lead");
    cur = b;
  };
  await bot.step("19 closed right after it was sent: the next visit shows the result", async () => {
    const before = bot.bridge.submits.length;
    await box(now).fill("100");
    await button(now).click();
    await expect.poll(() => sent(bot, before).length, { timeout: 60_000 }).toBe(1);
    await reopen("takeout-closed-19");
    await balanceIs(cur, "$900.00");
    await expect(button(now)).toBeEnabled({ timeout: 60_000 });
  });
  await bot.step("20 reloaded while it confirms", async () => {
    await box(now).fill("100");
    await button(now).click();
    await expect.poll(() => sent(cur, 0).length, { timeout: 60_000 }).toBe(1);
    await now.reload();
    await cur.connect("lead");
    await balanceIs(cur, "$800.00");
    await expect(button(now)).toBeEnabled({ timeout: 60_000 });
    expect(sent(cur, 0)).toHaveLength(1);
  });
  await bot.step("21 closed while the wallet was still asking: nothing was sent", async () => {
    await now.evaluate(() => void ((window as unknown as { botSign: unknown }).botSign = () => new Promise(() => undefined)));
    await box(now).fill("100");
    await button(now).click();
    await expect(now.getByRole("button", { name: "Check your wallet…" }).first()).toBeVisible({ timeout: 30_000 });
    const asked = cur;
    const before = asked.bridge.submits.length;
    await reopen("takeout-closed-21");
    await balanceIs(cur, "$800.00");
    await expect(button(now)).toBeEnabled({ timeout: 30_000 });
    expect(asked.bridge.submits.length).toBe(before);
  });
  await bot.step("22 taken by the network's door but never passed on, tab closed: held, then 'didn't go through'", async () => {
    cur.bridge.holdSubmits = true;
    await box(now).fill("100");
    await button(now).click();
    await expect.poll(() => cur.bridge.submits.length, { timeout: 60_000 }).toBe(1);
    await reopen("takeout-closed-22");
    await expect(button(now)).toBeDisabled();
    await expect(now.getByText("Your last payment didn't go through")).toBeVisible({ timeout: 6 * 60_000 });
    await expect(button(now)).toBeEnabled();
    await balanceIs(cur, "$800.00");
    await take(cur, "100");
    await balanceIs(cur, "$700.00");
  });
});

test("network gone: three", async ({ page }) => {
  const bot = await payroll(page, "network");
  await bot.step("23 gone before signing: nothing sent", async () => {
    let tried = 0;
    const down = (r: import("@playwright/test").Route) => {
      if (r.request().method() === "POST") tried++;
      return r.abort("internetdisconnected");
    };
    await page.route("**/chain/**", down);
    await box(page).fill("100");
    await button(page).click();
    await expect(card(page).locator(".notice-error")).toContainText("Couldn't reach the network.", { timeout: 60_000 });
    expect(tried).toBe(0);
    await page.unroute("**/chain/**", down);
  });
  await bot.step("24 it was sent, the answer got lost: no second one, the page finds it", async () => {
    const before = bot.bridge.submits.length;
    let once = true;
    const lost = async (r: import("@playwright/test").Route) => {
      if (!once) return r.fallback();
      once = false;
      await fetch(`${INDEXER}tx/submit`, { method: "POST", headers: { "Content-Type": "application/cbor" }, body: r.request().postDataBuffer() as unknown as BodyInit });
      await r.abort("connectionreset");
    };
    await page.route("**/chain/tx/submit", lost);
    await box(page).fill("100");
    await button(page).click();
    await balanceIs(bot, "$900.00");
    await expect(button(page)).toBeEnabled({ timeout: 90_000 });
    expect(bot.bridge.submits.length - before).toBe(0); // the first one went around the bridge: any here would be a second
    await page.unroute("**/chain/tx/submit", lost);
  });
  await bot.step("25 it never left: buttons off until its time is up, then it works again", async () => {
    const down = (r: import("@playwright/test").Route) => r.abort("internetdisconnected");
    await page.route("**/chain/tx/submit", down);
    await box(page).fill("100");
    await button(page).click();
    await expect(card(page).locator(".notice-error")).toContainText("It may still go through.", { timeout: 60_000 });
    await expect(button(page)).toBeDisabled();
    await expect(page.getByText("Your last payment didn't go through")).toBeVisible({ timeout: 6 * 60_000 });
    await page.unroute("**/chain/tx/submit", down);
    expect(await held(bot)).toBe(900);
    await take(bot, "100");
    await balanceIs(bot, "$800.00");
  });
});
