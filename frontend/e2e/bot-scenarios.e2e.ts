// 30 varied bot runs on the local devnet, each through the screens with real
// transactions: amounts (tiny, odd cents, large), schedules (weekly, every two
// weeks, monthly), start dates (today, or back-dated at setup), 1 to 5 team
// members, funding before or after adding people, collecting twice in a row,
// and stopping pay before the member collects. Each run checks both sides
// against numbers computed here with the contract's own fee rule.
//
// BOT_RUNS=3,7 runs only those; BOT_RUNS=1-5 a range.
import { expect, test } from "@playwright/test";

import { protocolFee } from "../../off-chain/src/payday/rules.js";
import { Bot, daysAgo, type Freq } from "./devnet/bot";
import { DOLLAR, FEE_BPS, giveDollars } from "./devnet/devnet";
import { devnetFile } from "./devnet/bot";

test.skip(() => process.env.BOT_SKIP === "1", "no local devnet running");

type M = { name: string; amount: string; freq: Freq; back: number | null };
type Scenario = { id: number; members: M[]; fundFirst: boolean; collectTwice: boolean; stopFirst: boolean; extra: string };

const NAMES = ["Alex Rivera", "Sam Chen", "Priya Nair", "Jordan Lee", "Maya Ortiz"];
const AMOUNTS = ["0.01", "0.37", "123.45", "999.99", "1,234.56", "2,400", "3,000", "87.13", "250,000", "15.5", "0.99", "42"];
const FREQS: Freq[] = ["weekly", "two-weekly", "monthly"];
const PERIOD_DAYS: Record<Freq, number> = { weekly: 7, "two-weekly": 14, monthly: 30 };

// A fixed, seeded list: the same 30 runs every time, covering every case above.
function scenarios(): Scenario[] {
  let seed = 20261211;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const out: Scenario[] = [];
  for (let id = 1; id <= 30; id++) {
    const count = ((id - 1) % 5) + 1;
    const fundFirst = id % 3 === 0;
    const members: M[] = [];
    for (let i = 0; i < count; i++) {
      const freq = FREQS[(id + i) % 3];
      // Back-dated at setup (only when people are listed at setup), past one or two paydays; else today.
      const back = !fundFirst && (id + i) % 4 !== 0 ? PERIOD_DAYS[freq] * (1 + ((id + i) % 2)) + 1 + Math.floor(rnd() * 3) : null;
      members.push({ name: NAMES[i], amount: AMOUNTS[(id * 3 + i * 5) % AMOUNTS.length], freq, back });
    }
    out.push({ id, members, fundFirst, collectTwice: id % 2 === 0, stopFirst: id % 5 === 2, extra: ["0", "0.01", "17.29", "500"][id % 4] });
  }
  return out;
}

const units = (text: string) => {
  const [w, f = ""] = text.replace(/,/g, "").split(".");
  return BigInt(w) * DOLLAR + BigInt(f.padEnd(6, "0"));
};
const usd = (u: bigint) => `$${(Number(u / 10_000n) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plain = (u: bigint) => `${u / DOLLAR}.${String((u % DOLLAR) / 10_000n).padStart(2, "0")}`;
/** Paydays passed since a back-dated start (local midnight `back` days ago, like the date field). */
function earned(m: M): bigint {
  if (m.back === null) return 0n;
  const [y, mo, d] = daysAgo(m.back).split("-").map(Number);
  const start = new Date(y, mo - 1, d).getTime();
  return BigInt(Math.floor((Date.now() - start) / (PERIOD_DAYS[m.freq] * 86_400_000))) * units(m.amount);
}

function wanted(): Set<number> | null {
  const v = (process.env.BOT_RUNS ?? "").trim();
  if (!v) return null;
  const s = new Set<number>();
  for (const part of v.split(",")) {
    const [a, b] = part.split("-").map(Number);
    for (let i = a; i <= (b || a); i++) s.add(i);
  }
  return s;
}

const only = wanted();
for (const sc of scenarios()) {
  if (only && !only.has(sc.id)) continue;
  const label = `run ${String(sc.id).padStart(2, "0")}: ${sc.members.length} member(s) [${sc.members.map((m) => `${m.amount} ${m.freq}${m.back === null ? " today" : ` -${m.back}d`}`).join("; ")}]${sc.fundFirst ? ", fund first" : ""}${sc.collectTwice ? ", collect twice" : ""}${sc.stopFirst ? ", stop then collect" : ""}`;
  test(label, async ({ page }) => {
    const bot = new Bot(page, `run-${String(sc.id).padStart(2, "0")}`);
    const dev = devnetFile();
    await bot.start();
    const owed = sc.members.map(earned);
    const owedTotal = owed.reduce((a, b) => a + b, 0n);
    const fees = owed.map((o) => protocolFee(o, FEE_BPS));
    // Covers every collect plus a margin, in whole cents (what the Amount field takes).
    let fund = ((owedTotal + fees.reduce((a, b) => a + b, 0n) + units(sc.extra) + DOLLAR + 9_999n) / 10_000n) * 10_000n;
    bot.save({ scenario: sc, expected: { owed: owed.map(String), fund: String(fund) } });

    await bot.step("wallets and test dollars", async () => {
      await bot.wallets.make("approver", 300);
      for (const m of sc.members) await bot.wallets.make(m.name, 20);
      // Enough for the app's own "What's ready now" amount too (pay owed to people listed earlier is held at the 5% fee cap).
      await giveDollars(dev, bot.wallets.address("approver"), (owedTotal * 106n) / 100n / DOLLAR + fund / DOLLAR + 2n);
    });
    await bot.step("sign in as the approver", async () => {
      await page.goto("/");
      await bot.connect("approver");
    });
    const atSetup = sc.fundFirst ? [] : sc.members;
    await bot.step(`set up with ${atSetup.length} member(s)`, async () => {
      await bot.setUp({ team: `Run ${sc.id} Studio`, approvers: ["approver"], members: atSetup.map((m) => ({ name: m.name, wallet: m.name, amount: m.amount, freq: m.freq, start: daysAgo(m.back ?? 0) })) });
      expect(await bot.tile("tile-owed")).toBe(usd(owedTotal));
    });
    await bot.step(owedTotal > 0n ? `add funds: press "What's ready now" and add exactly that` : `add funds ${usd(fund)}`, async () => {
      if (owedTotal > 0n) {
        // What a finance manager does: take the app's own answer to "how much is enough?".
        const card = page.locator("#add-funds");
        await card.locator(".picks button", { hasText: "What's ready now" }).click();
        fund = units(await card.getByRole("textbox", { name: /^Amount/ }).inputValue());
        expect(fund).toBeGreaterThanOrEqual(owedTotal + fees.reduce((a, b) => a + b, 0n));
      }
      await bot.addFunds(plain(fund));
      await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fund), { timeout: 30_000 });
      // Funded with the app's own amount, nobody is left waiting.
      if (owedTotal > 0n) await expect(page.getByText("Waiting for funds", { exact: true })).toHaveCount(0);
    });
    if (sc.fundFirst)
      for (const m of sc.members)
        await bot.step(`add ${m.name} later (${m.amount} ${m.freq}, from today)`, async () => {
          await bot.addMember({ name: m.name, wallet: m.name, amount: m.amount, freq: m.freq });
          await bot.submitAddMember();
          await expect(bot.memberRow(m.name)).toBeVisible();
        });

    let paid = 0n;
    let fee = 0n;
    // Collect for the smallest and the largest pay ready (tiny and large amounts; keeps a run to a few minutes).
    const ready = sc.members.map((m, i) => ({ m, i })).filter(({ i }) => owed[i] > 0n).sort((a, b) => (owed[a.i] < owed[b.i] ? -1 : owed[a.i] > owed[b.i] ? 1 : 0));
    const collectors = ready.length > 1 ? [ready[0], ready[ready.length - 1]] : ready;
    for (const [k, { m, i }] of collectors.entries()) {
      if (sc.stopFirst && k === 0)
        await bot.step(`stop ${m.name}'s pay first`, async () => {
          await bot.tab("Payroll");
          await bot.stopPay(m.name);
        });
      await bot.step(`${m.name} collects ${usd(owed[i])}`, async () => {
        await bot.connect(m.name);
        const card = await bot.myPay();
        await expect(card.locator(".ready strong")).toHaveText(usd(owed[i]));
        // How many people are paid ahead: listed earlier and able to collect first (a stopped person who collected everything isn't).
        const ahead = i - (sc.stopFirst && k === 1 && collectors[0].i < i ? 1 : 0);
        await expect(card.getByTestId("ahead")).toHaveText(ahead === 0 ? "No one is paid ahead of you on this payroll." : new RegExp(`^${ahead} ${ahead === 1 ? "person is" : "people are"} paid ahead of you on this payroll`));
        await bot.collect();
        await expect(card.locator(".ready strong")).toHaveText("$0.00");
        paid += owed[i];
        fee += fees[i];
      });
      if (sc.collectTwice)
        await bot.step(`${m.name} tries to collect again: nothing to collect, nothing sent`, async () => {
          const before = bot.bridge.submits.length;
          const btn = page.getByRole("button", { name: "Collect my pay", exact: true });
          await expect(btn).toBeDisabled();
          await btn.click({ force: true }).catch(() => undefined);
          await page.waitForTimeout(1500);
          expect(bot.bridge.submits.length).toBe(before);
        });
      if (sc.stopFirst && k === 0)
        await bot.step(`after stopping, ${m.name} has nothing more coming`, async () => {
          await expect(page.getByTestId("tile-next-me").locator(".tile-value")).toHaveText("None");
        });
    }
    if (collectors.length === 0)
      await bot.step("nobody has pay ready yet: My pay shows $0.00 and Collect is off", async () => {
        const m = sc.members[0];
        await bot.connect(m.name);
        const card = await bot.myPay();
        await expect(card.locator(".ready strong")).toHaveText("$0.00");
        await expect(page.getByRole("button", { name: "Collect my pay", exact: true })).toBeDisabled();
      });

    await bot.step("the approver's side and the records match", async () => {
      await bot.connect("approver");
      await bot.tab("Payroll");
      await expect(page.getByTestId("tile-paid").locator(".tile-value")).toHaveText(usd(paid), { timeout: 30_000 });
      await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fund - paid - fee), { timeout: 30_000 });
      const csv = await bot.exportCsv();
      const rows = csv.trim().split(/\r?\n/).slice(1);
      expect(rows.filter((r) => r.includes("Collected pay")).length).toBe(collectors.length);
      expect(rows.filter((r) => r.includes("Added funds")).length).toBe(1);
      for (const { m, i } of collectors) expect(rows.some((r) => r.includes(m.name) && r.includes(plain(owed[i])))).toBe(true);
    });
    await bot.step("no console errors, no devnet errors", async () => {
      expect(bot.consoleErrors).toEqual([]);
      expect(bot.bridge.errors).toEqual([]);
    });
    bot.save({ scenario: sc, expected: { owed: owed.map(String), fund: String(fund), paid: String(paid), fee: String(fee) } });
  });
}
