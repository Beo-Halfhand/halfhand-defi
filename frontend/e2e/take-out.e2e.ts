// "Take money out", in the built app against a fake ledger (./ledger.ts) and
// keys made up for this run. The builder runs the real contract over every
// transaction before it is signed, so "the contract refuses" below is the
// contract's own answer, not the app's.
//
// Only for a build with the switch on (PAYDAY_TAKE_OUT=on); without it, one
// test checks that the card isn't there.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BlockfrostProvider, MeshWallet, serializeData } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { keyHashOf, PaydayContract } from "../../off-chain/src/payday/contract.js";
import { potDatumData, type Payee, type PotDatum } from "../../off-chain/src/payday/data.js";
import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const ON = (process.env.PAYDAY_TAKE_OUT ?? "").trim() === "on";
const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const record = JSON.parse(readFileSync(join(root, "deployments/preprod.json"), "utf8"));
const usdm = JSON.parse(readFileSync(join(root, "deployments/preprod.usdm.json"), "utf8"));
const DAY = 86_400_000;
const POT = record.pot.policyId + "5c".repeat(32);
const POT2 = record.pot.policyId + "7d".repeat(32);
const TEAM = "Northwind Studio";
const $ = (d: number) => (BigInt(Math.round(d * 100)) * 10n ** BigInt(usdm.decimals)) / 100n;
type Who = { wallet: MeshWallet; address: string; words: string[] };

const someone = async (): Promise<Who> => {
  const words = MeshWallet.brew() as string[];
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  return { wallet, address: await wallet.getChangeAddress(), words };
};
const purse = (ledger: FakeLedger, w: Who, tag: string) => {
  ledger.add({ address: w.address, tx_hash: tag.repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "5000000" }], inline_datum: null });
  ledger.add({ address: w.address, tx_hash: tag.repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "60000000" }], inline_datum: null });
};
/** $100 a week; `daysAgo` back; `paid` weeks collected. */
const payee = (address: string, daysAgo: number, paid = 0): Payee => ({ address, amount: $(100), start: Date.now() - daysAgo * DAY, period: 7 * DAY, claimed: $(100 * paid), end: null });

type Setup = { held?: bigint; payees?: Payee[]; threshold?: number; others?: Who[]; ada?: boolean; tx?: string; id?: string };
function putPot(ledger: FakeLedger, approver: Who, s: Setup) {
  const datum: PotDatum = {
    team: { members: [approver, ...(s.others ?? [])].map((w) => keyHashOf(w.address)), threshold: s.threshold ?? 1 },
    unit: s.ada ? { policy: "", name: "" } : { policy: usdm.policyId, name: usdm.assetNameHex },
    payees: s.payees ?? [],
  };
  const held = s.held ?? $(1000);
  ledger.add({
    address: record.pot.address,
    tx_hash: (s.tx ?? "a5").repeat(32),
    output_index: 0,
    amount: [...(s.ada ? [{ unit: "lovelace", quantity: String(held) }] : [{ unit: "lovelace", quantity: "3000000" }, { unit: usdm.unit, quantity: String(held) }]), { unit: s.id ?? POT, quantity: "1" }],
    inline_datum: serializeData(potDatumData(datum)),
  });
}
const heldNow = (ledger: FakeLedger, unit: string = usdm.unit) =>
  BigInt(ledger.at(record.pot.address).find((u) => u.amount.some((a) => a.unit === POT))!.amount.find((a) => a.unit === unit)?.quantity ?? "0");
const has = (ledger: FakeLedger, address: string, unit: string = usdm.unit) =>
  ledger.at(address).reduce((s, u) => s + BigInt(u.amount.find((a) => a.unit === unit)?.quantity ?? "0"), 0n);

async function open(page: Page, ledger: FakeLedger, w: Who, opts: Parameters<typeof connectableWallet>[4] & { names?: Record<string, string>; before?: () => Promise<unknown> } = {}) {
  await ledger.serve(page);
  await opts.before?.();
  await page.route(`**/chain/assets/${usdm.unit}`, (r) => r.fulfill({ json: { asset: usdm.unit, onchain_metadata: { decimals: usdm.decimals } } }));
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  await connectableWallet(page, ledger, w.wallet, w.address, opts);
  await page.addInitScript((names) => localStorage.setItem("payday.payrollNames", JSON.stringify(names)), opts.names ?? { [POT]: TEAM });
  await signIn(page);
}
async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(page.getByText("Signed in with your wallet")).toBeVisible({ timeout: 15_000 });
}
/** The contract's own no, as the builder reports it (not a network or a wallet problem). */
const REFUSED = /^EVALUATION_FAILED spend: script evaluation failed: Spend/;
const said = (p: Promise<unknown>) => p.then(() => "it was allowed", (e: { code?: string; message?: string }) => `${e.code} ${e.message}`);
const card = (page: Page) => page.getByTestId("take-out");
const amount = (page: Page) => card(page).getByRole("textbox", { name: /^Amount/ });
const press = (page: Page) => card(page).getByRole("button", { name: /^Take (out|money)/ }).click();
const balance = (page: Page) => page.getByTestId("tile-balance").locator(".tile-value");

test("without the switch there is no card", async ({ page }) => {
  test.skip(ON, "this build has the switch on");
  await page.route("**/chain/**", (r) => r.fulfill({ status: 404, json: {} }));
  await page.goto("/?demo");
  await expect(page.locator("#add-funds")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test.describe("with the switch on", () => {
  test.skip(!ON, "build with PAYDAY_TAKE_OUT=on");
  test.setTimeout(90_000);

  test("an approver takes money out: it lands in the wallet that signed, earned pay stays", async ({ page }) => {
    const { errors } = collectErrors(page);
    const ledger = new FakeLedger(1_500);
    const me = await someone();
    const other = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, { payees: [payee(other.address, 8), payee(me.address, 8, 1)], others: [other] }); // $100 earned, not collected
    await open(page, ledger, me);
    await expect(card(page).getByTestId("free-now")).toHaveText("You can take out up to $895.00 tUSDM right now. $105.00 stays in: pay your team has earned and can collect, with room for PayDay's fee.");
    await amount(page).fill("250.50");
    await expect(card(page).getByTestId("take-out-review")).toHaveText(`Before you sign: $250.50 tUSDM leaves ${TEAM}, and $749.50 stays. The other approver isn't asked. They see it in Payment history. Your wallet asks you to sign.`);
    await press(page);
    await expect(card(page).locator(".notice-ok")).toContainText("$250.50 tUSDM is out of the payroll and in your wallet.", { timeout: 30_000 });
    await expect(balance(page)).toHaveText("$749.50");
    expect(heldNow(ledger)).toBe($(749.5));
    expect(has(ledger, me.address)).toBe($(250.5));
    expect(ledger.submitted).toHaveLength(1);
    expect(await page.evaluate(() => localStorage.getItem("payday.unclearTxs"))).toBeNull();
    // Payment history says where it went, read back from the chain.
    await page.getByRole("tab", { name: "Payment history" }).click();
    await expect(page.locator("table.data")).toContainText(`Moved money out to ${me.address.slice(0, 10)}…${me.address.slice(-4)}`, { timeout: 15_000 });
    await expect(page.locator("table.data")).toContainText("$250.50");
    expect(errors).toEqual([]);
  });

  test("the picks: keep the next payday covered, or everything that's free; a short payday is said before signing", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, { payees: [payee((await someone()).address, 8)] });
    await open(page, ledger, me);
    const picks = card(page).locator(".picks button");
    await expect(picks).toHaveText([/^Keep the next payday covered: \$799\.00$/, /^Everything that's free: \$895\.00$/]);
    await picks.first().click();
    await expect(card(page).getByTestId("take-out-short")).toContainText("short by"); // the payday after the next one
    await picks.nth(1).click();
    await expect(amount(page)).toHaveValue("895.00");
    await expect(card(page).getByTestId("take-out-short")).toContainText("they can't all collect that pay until you add funds again.");
    await press(page);
    await expect(card(page).locator(".notice-ok")).toBeVisible({ timeout: 30_000 });
    expect(heldNow(ledger)).toBe($(105));
    await expect(card(page).getByTestId("nothing-free")).toHaveText("Nothing can be taken out right now. Your team has earned pay that comes first: $105.00 with room for PayDay's fee. This one holds $105.00.");
  });

  test("too much: refused on the page, and by the contract if someone skips the page", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, { payees: [payee((await someone()).address, 8)] });
    let signs = 0;
    await open(page, ledger, me, { beforeSign: async () => void signs++ });
    await amount(page).fill("895.01");
    await press(page);
    await expect(card(page).locator(".field-error")).toContainText("That's too much. You can take out up to $895.00 right now.");
    expect(signs).toBe(0);
    // With code, the library's own check taken away: the exact limit passes, one millionth of a dollar more doesn't.
    await expect(byCode(ledger, me, $(895))).resolves.toBeTruthy();
    expect(await said(byCode(ledger, me, $(895) + 1n))).toMatch(REFUSED);
    expect(ledger.submitted).toHaveLength(0);
  });

  test("the wrong person: sees no payroll, and the contract refuses them", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const [me, stranger, member] = [await someone(), await someone(), await someone()];
    purse(ledger, stranger, "b2");
    purse(ledger, member, "b3");
    putPot(ledger, me, { payees: [payee(member.address, 8)] });
    await open(page, ledger, stranger);
    await expect(page.getByRole("heading", { name: "Set up payroll" })).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    for (const w of [stranger, member]) expect(await said(byCode(ledger, w, $(10)))).toMatch(REFUSED);
    expect(ledger.submitted).toHaveLength(0);
  });

  test("the payroll changed since the page was drawn: refused with the new limit, nothing signed", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    let signs = 0;
    await open(page, ledger, me, { beforeSign: async () => void signs++ });
    await amount(page).fill("900");
    for (const k of [...ledger.utxos.keys()]) if (k.startsWith("a5".repeat(32))) ledger.utxos.delete(k);
    putPot(ledger, me, { held: $(300), tx: "a6" });
    await press(page);
    await expect(card(page).locator(".notice-error")).toContainText("That's too much. You can take out up to $300.00 right now.", { timeout: 20_000 });
    expect(signs).toBe(0);
    // The page itself shows what's left now, without anyone pressing Refresh.
    await expect(balance(page)).toHaveText("$300.00", { timeout: 5_000 });
    await expect(card(page).getByTestId("free-now")).toContainText("$300.00");
  });

  /** The payroll moves to another transaction's output: someone else changed it. */
  const moved = (ledger: FakeLedger, approver: Who, s: Setup) => {
    for (const k of [...ledger.utxos.keys()]) if (k.startsWith("a5".repeat(32))) ledger.utxos.delete(k);
    putPot(ledger, approver, { tx: "a6", ...s });
  };
  const payrollCard = (page: Page, name: string) => page.getByTestId("payroll-card").filter({ hasText: name }).first();
  /** Two payrolls of mine, Northwind Studio ($1,000) open and Lakeside ($5,000) next to it. */
  async function openTwo(page: Page, ledger: FakeLedger, me: Who, s: Setup = {}, opts: Parameters<typeof connectableWallet>[4] = {}) {
    putPot(ledger, me, s);
    putPot(ledger, me, { held: $(5000), tx: "c4", id: POT2 });
    await open(page, ledger, me, { ...opts, names: { [POT]: TEAM, [POT2]: "Lakeside" } });
    await payrollCard(page, TEAM).click();
    await expect(page.getByTestId("payroll-title")).toHaveText(TEAM);
  }

  test("an old page, and the amount still fits: refused, the new rest and the warning show, one more press goes through", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const [me, other, member] = [await someone(), await someone(), await someone()];
    purse(ledger, me, "b1");
    // $100 a week for three more weeks: with the $100 earned already, $700 covers it all, $200 doesn't.
    const payees = [{ ...payee(member.address, 8), end: Date.now() + 21 * DAY }];
    putPot(ledger, me, { payees, others: [other] });
    let signs = 0;
    await open(page, ledger, me, { beforeSign: async () => void signs++ });
    await amount(page).fill("500");
    await expect(card(page).getByTestId("take-out-review")).toContainText("$500.00 stays");
    await expect(card(page).getByTestId("take-out-short")).toHaveCount(0);
    moved(ledger, me, { payees, others: [other], held: $(700) }); // the other approver took $300
    await press(page);
    await expect(card(page).locator(".notice-error")).toHaveText("This payroll changed since the page last read it. It holds $700.00 now. Nothing was sent. Check the new numbers, then press again.", { timeout: 20_000 });
    expect(signs).toBe(0);
    expect(ledger.submitted).toHaveLength(0);
    // The page shows what's true now, with the amount still in the box, before anyone presses again.
    await expect(balance(page)).toHaveText("$700.00", { timeout: 5_000 });
    await expect(amount(page)).toHaveValue("500");
    await expect(card(page).getByTestId("take-out-review")).toContainText("$200.00 stays");
    await expect(card(page).getByTestId("take-out-short")).toContainText("short by");
    await press(page);
    await expect(card(page).locator(".notice-ok")).toContainText("$500.00 tUSDM is out of the payroll and in your wallet.", { timeout: 30_000 });
    expect(heldNow(ledger)).toBe($(200));
  });

  test("before anything is typed, the card says what one approver can do alone", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const [me, other] = [await someone(), await someone()];
    purse(ledger, me, "b1");
    putPot(ledger, me, { payees: [payee(other.address, 8)], others: [other] });
    await open(page, ledger, me);
    await expect(amount(page)).toHaveValue("");
    await expect(card(page).getByTestId("alone")).toHaveText("Any one approver can do this alone, without asking the others. That includes money meant for later paydays.");
    // The only approver has nobody to ask.
    moved(ledger, me, { payees: [payee(other.address, 8)] });
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(card(page).getByTestId("free-now")).toHaveText("You can take out up to $895.00 tUSDM right now. This includes money meant for later paydays. $105.00 stays in: pay your team has earned and can collect, with room for PayDay's fee.");
    await expect(card(page).getByTestId("alone")).toHaveCount(0);
  });

  test("the answer to sending gets lost but it lands: the old message and the amount are gone, so no second press asks again", async ({ page }) => {
    const ledger = new FakeLedger(3_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    await open(page, ledger, me);
    await page.route("**/chain/tx/submit", async (r) => {
      ledger.submit(r.request().postDataBuffer()!.toString("hex"));
      await r.abort("internetdisconnected");
    });
    await amount(page).fill("400");
    await press(page);
    await expect(card(page).locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
    await expect(page.getByText("Your last payment went through")).toBeVisible({ timeout: 60_000 });
    await expect(balance(page)).toHaveText("$600.00", { timeout: 15_000 });
    await expect(card(page).locator(".notice-error")).toHaveCount(0);
    await expect(amount(page)).toHaveValue("");
    await expect(card(page).locator("button.btn-primary")).toHaveText("Take money out");
    expect(ledger.submitted).toHaveLength(1);
  });

  test("removed as an approver while the page is open: the reason stays on the screen", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const [me, other] = [await someone(), await someone()];
    purse(ledger, me, "b1");
    await openTwo(page, ledger, me, { others: [other] });
    await amount(page).fill("100");
    moved(ledger, other, {});
    await press(page);
    const why = card(page).locator(".notice-error");
    await expect(why).toHaveText("Only this payroll's approvers can take money out, and this wallet isn't one of them. Nothing was sent.", { timeout: 20_000 });
    await page.waitForTimeout(4_000); // the first follow-up read would come at 3 s
    await expect(page.getByTestId("payroll-title")).toHaveText(TEAM);
    await expect(why).toBeVisible();
    // Once the page reads again the payroll is gone, and its message isn't shown on the other one.
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByTestId("payroll-title")).toHaveText("Lakeside");
    await expect(why).toHaveCount(0);
    expect(ledger.submitted).toHaveLength(0);
  });

  test("a message stays with its own payroll", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    await openTwo(page, ledger, me);
    await amount(page).fill("250");
    await press(page);
    const done = card(page).locator(".notice-ok");
    await expect(done).toContainText("$250.00 tUSDM is out of the payroll", { timeout: 30_000 });
    await payrollCard(page, "Lakeside").click();
    await expect(page.getByTestId("payroll-title")).toHaveText("Lakeside");
    await expect(done).toHaveCount(0);
    await payrollCard(page, TEAM).click();
    await expect(done).toContainText("$250.00 tUSDM is out of the payroll");
  });

  test("PayDay's fee can't be read: the card says it can't tell about the coming paydays", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, { payees: [payee((await someone()).address, 8)] });
    let letGo!: () => void;
    const held = new Promise<void>((r) => (letGo = r));
    const noFee = async (r: import("@playwright/test").Route) => {
      await held;
      await r.fulfill({ status: 500, json: {} });
    };
    await open(page, ledger, me, { before: () => page.route(`**/chain/addresses/${record.settings.address}/**`, noFee) });
    await amount(page).fill("890");
    const note = card(page).getByTestId("take-out-fee-unread");
    await expect(note).toHaveText("PayDay's fee is still being read, so this page can't tell yet whether the coming paydays stay covered.");
    letGo();
    await expect(note).toHaveText("PayDay's fee couldn't be read, so this page can't tell whether the coming paydays stay covered.", { timeout: 30_000 });
    // Nobody is due any pay: nothing to warn about.
    moved(ledger, me, {});
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(card(page).getByTestId("free-now")).toContainText("$1,000.00");
    await expect(card(page).getByTestId("take-out-review")).toBeVisible();
    await expect(note).toHaveCount(0);
  });

  test("two approvers at once: one goes through, the other is told someone else was first", async ({ browser }) => {
    const ledger = new FakeLedger(3_000);
    const [a, b] = [await someone(), await someone()];
    purse(ledger, a, "b1");
    purse(ledger, b, "b2");
    putPot(ledger, a, { others: [b] });
    const pages = await Promise.all([browser.newPage(), browser.newPage()]);
    let waiting = 0;
    let go!: () => void;
    const both = new Promise<void>((r) => (go = r));
    const hold = async () => {
      if (++waiting === 2) go();
      await both; // both wallets are open on the same payroll
    };
    await open(pages[0], ledger, a, { beforeSign: hold });
    await open(pages[1], ledger, b, { beforeSign: hold });
    for (const p of pages) await amount(p).fill("600");
    await Promise.all(pages.map(press));
    const outcomes = await Promise.all(
      pages.map(async (p) => {
        const n = card(p).locator(".notice-ok, .notice-error").first();
        await expect(n).toBeVisible({ timeout: 40_000 });
        return n.innerText();
      }),
    );
    expect(outcomes.filter((t) => t.includes("is out of the payroll and in your wallet"))).toHaveLength(1);
    expect(outcomes.filter((t) => t.includes("Someone else used this payroll at the same moment"))).toHaveLength(1);
    expect(ledger.submitted).toHaveLength(1);
    for (const p of pages) await expect(balance(p)).toHaveText("$400.00", { timeout: 15_000 });
    expect(heldNow(ledger)).toBe($(400));
    expect(has(ledger, a.address) + has(ledger, b.address)).toBe($(600));
    await Promise.all(pages.map((p) => p.close()));
  });

  test("the tab is closed halfway: the next visit says it's checking, keeps the buttons off, then shows the result", async ({ context }) => {
    const ledger = new FakeLedger(12_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    const first = await context.newPage();
    await open(first, ledger, me);
    await amount(first).fill("400");
    await press(first);
    await expect.poll(() => ledger.submitted.length, { timeout: 20_000 }).toBe(1);
    await first.close();
    const again = await context.newPage();
    await open(again, ledger, me);
    await expect(again.getByText("Checking whether the network recorded your last payment…")).toBeVisible();
    await expect(card(again).locator("button.btn-primary")).toBeDisabled();
    await expect(again.getByText("Your last payment went through")).toBeVisible({ timeout: 40_000 });
    await expect(balance(again)).toHaveText("$600.00");
    await expect(card(again).locator("button.btn-primary")).toBeEnabled();
    expect(ledger.submitted).toHaveLength(1);
  });

  test("two tabs, and the one that sent it is closed: the other finds out by itself", async ({ context }) => {
    const ledger = new FakeLedger(8_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    const [first, second] = [await context.newPage(), await context.newPage()];
    await open(first, ledger, me);
    await open(second, ledger, me);
    await amount(first).fill("400");
    await press(first);
    await expect.poll(() => ledger.submitted.length, { timeout: 20_000 }).toBe(1);
    await first.close();
    await expect(card(second).locator("button.btn-primary")).toBeDisabled();
    await expect(second.getByText("Your last payment went through")).toBeVisible({ timeout: 40_000 });
    await expect(balance(second)).toHaveText("$600.00");
    await expect(card(second).locator("button.btn-primary")).toBeEnabled();
  });

  test("the network drops: before signing nothing is sent; while sending, it waits and then says what happened", async ({ page }) => {
    const ledger = new FakeLedger(500);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    let signs = 0;
    let dropAtSign = false;
    await open(page, ledger, me, {
      beforeSign: async () => {
        signs++;
        if (dropAtSign) await page.context().setOffline(true);
      },
    });
    const down = (r: import("@playwright/test").Route) => r.abort("internetdisconnected");
    await amount(page).fill("100");
    await page.route("**/chain/**", down);
    await press(page);
    await expect(card(page).locator(".notice-error")).toContainText("Couldn't reach the network.", { timeout: 20_000 });
    expect(signs).toBe(0);
    await page.unroute("**/chain/**", down);

    // Now it drops the moment the wallet has signed.
    dropAtSign = true;
    let sending = true;
    const lost = (r: import("@playwright/test").Route) => (sending ? r.abort("internetdisconnected") : r.fallback());
    await page.route("**/chain/tx/submit", lost);
    await press(page);
    await expect(card(page).locator(".notice-error")).toContainText("It may still go through.", { timeout: 40_000 });
    await expect(card(page).locator("button.btn-primary")).toBeDisabled();
    expect(ledger.submitted).toHaveLength(0);
    expect(heldNow(ledger)).toBe($(1000));
    sending = false;
    await page.context().setOffline(false);
    // Another approver's change moves the payroll: the lost one can never land now, and the page says so.
    for (const k of [...ledger.utxos.keys()]) if (k.startsWith("a5".repeat(32))) ledger.utxos.delete(k);
    putPot(ledger, me, { held: $(1000), tx: "a7" });
    await expect(page.getByText("Your last payment didn't go through")).toBeVisible({ timeout: 40_000 });
    await expect(card(page).locator("button.btn-primary")).toBeEnabled();
  });

  test("closing the wallet's popup sends nothing; two signatures needed: said, no form", async ({ page }) => {
    const ledger = new FakeLedger(500);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, {});
    await open(page, ledger, me, { beforeSign: async () => Promise.reject(Object.assign(new Error("user declined"), { code: 2, info: "User declined to sign" })) });
    await amount(page).fill("100");
    await press(page);
    await expect(card(page).locator(".notice-error")).toHaveText("You cancelled the request in your wallet. Nothing was sent.", { timeout: 20_000 });
    expect(ledger.submitted).toHaveLength(0);
    for (const k of [...ledger.utxos.keys()]) if (k.startsWith("a5".repeat(32))) ledger.utxos.delete(k);
    putPot(ledger, me, { threshold: 2, others: [await someone()], tx: "a8" });
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(card(page)).toContainText("This payroll needs 2 approvers to sign. PayDay can only ask one wallet for now");
    await expect(amount(page)).toHaveCount(0);
  });

  test("a tADA payroll keeps its 20 tADA", async ({ page }) => {
    const ledger = new FakeLedger(1_000);
    const me = await someone();
    purse(ledger, me, "b1");
    putPot(ledger, me, { ada: true, held: 70_000_000n });
    await open(page, ledger, me);
    await expect(card(page).getByTestId("free-now")).toHaveText("You can take out up to 50 tADA right now. This includes money meant for later paydays. A payroll in tADA also keeps 20 tADA for itself.");
    await card(page).getByRole("button", { name: /^Everything that's free/ }).click();
    await press(page);
    await expect(card(page).locator(".notice-ok")).toContainText("50 tADA is out of the payroll and in your wallet.", { timeout: 30_000 });
    expect(heldNow(ledger, "lovelace")).toBe(20_000_000n);
    await expect(card(page).getByTestId("nothing-free")).toHaveText("Nothing can be taken out right now. A payroll in tADA has to keep 20 tADA. This one holds 20 tADA.");
  });
});

/**
 * Someone with the code instead of the app: the library's own limit is taken
 * away (it sees no pay owed), the payroll's next state stays honest, so only
 * the contract is left to say no. Answers the built transaction.
 */
async function byCode(ledger: FakeLedger, w: Who, amount: bigint) {
  const http = await ledger.listen();
  try {
    const provider = new BlockfrostProvider(`${http.url}/chain`);
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, key: { type: "mnemonic", words: w.words } });
    const c = new PaydayContract({ provider, network: "preprod", networkId: 0, wallet: wallet as never, record });
    const pot = await c.pot(POT);
    const x = c as unknown as { pot: () => Promise<unknown>; continuation: (p: unknown, d: PotDatum, v: Record<string, bigint>) => unknown };
    const real = x.continuation.bind(c);
    x.pot = async () => ({ ...pot, datum: { ...pot.datum, payees: [] } });
    x.continuation = (p, _d, v) => real(p, pot.datum, v);
    return await c.withdraw(POT, amount, w.address);
  } finally {
    http.close();
  }
}
