// Teams on a local devnet: one lead runs more than one payroll, one of them
// set up from a spreadsheet, and a team member on two payrolls collects from
// each. The built app, real transactions, throwaway keys; never preprod (see
// e2e/devnet/devnet.ts).
//
//  - "teams walk-through": Northwind Studio typed in, then "+ New payroll"
//    Lakeside Café from a 20-person .csv file (Excel-style quotes, CRLF, a
//    byte-order mark, a blank line), after a refused import that sends
//    nothing; the header picker; both funded; Alex collects from each.
//  - "teams run NN": varied runs (2 or 3 payrolls, CSV of 1 to 30 people,
//    pasted or a file, the shared member anywhere on the list, typed rows
//    plus an import).
//  - "teams chaos": double-clicks, switching payrolls mid-confirm, an
//    account switched behind the app's back, and a list that shifts under an
//    open My pay.
//
// BOT_TEAM_RUNS=1,4 or 2-5 runs only some of the varied runs.
import { expect, test, type Page } from "@playwright/test";

import { protocolFee } from "../../off-chain/src/payday/rules.js";
import { Bot, daysAgo, devnetFile, type Freq } from "./devnet/bot";
import { DOLLAR, FEE_BPS, giveDollars } from "./devnet/devnet";

test.skip(() => process.env.BOT_SKIP === "1", "no local devnet running");

const PERIOD_DAYS: Record<Freq, number> = { weekly: 7, "two-weekly": 14, monthly: 30 };
const CSV_FREQ: Record<Freq, string> = { weekly: "Weekly", "two-weekly": "every two weeks", monthly: "monthly" };
// Made-up names only.
const NAMES = [
  "Jordan Lee", "Maya Ortiz", "Diego Alvarez", "Hana Kim", "Omar Haddad", "Lena Fischer", "Tomas Silva", "Aisha Bello", "Ravi Menon", "Chloe Martin",
  "Kofi Mensah", "Ines Duarte", "Noah Becker", "Yuki Tanaka", "Sara Lindqvist", "Mateo Rossi", "Zara Patel", "Ethan Brooks", "Lucia Romero", "Felix Wagner",
  "Grace Owusu", "Ivan Petrov", "Nadia Rahman", "Leo Moreau", "Amara Eze", "Jonas Berg", "Priyanka Rao", "Sofia Costa", "Marcus Hill", "Elena Novak",
];

type M = { name: string; amount: string; freq: Freq; back: number | null };
const units = (text: string) => {
  const [w, f = ""] = text.replace(/[$,]/g, "").split(".");
  return BigInt(w) * DOLLAR + BigInt(f.padEnd(6, "0"));
};
const usd = (u: bigint) => `$${(Number(u / 10_000n) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Pay earned so far: whole periods since local midnight `back` days ago (like the date field and the CSV's dates). */
function earned(m: M): bigint {
  if (m.back === null) return 0n;
  const [y, mo, d] = daysAgo(m.back).split("-").map(Number);
  return BigInt(Math.floor((Date.now() - new Date(y, mo - 1, d).getTime()) / (PERIOD_DAYS[m.freq] * 86_400_000))) * units(m.amount);
}
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

/** A spreadsheet's CSV for these people; `excel` writes it the way Excel does (BOM, CRLF, quotes, a blank line). */
function toCsv(bot: Bot, people: M[], excel: boolean): string {
  const nl = excel ? "\r\n" : "\n";
  const rows = people.map((m, i) => {
    // Excel quotes "1,500.00"; a plain file writes 1500 (an unquoted 1,500 would split the row, and the app refuses that).
    const amount = excel && units(m.amount) >= 1000n * DOLLAR ? `"${(Number(units(m.amount)) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2 })}"` : m.amount.replace(/,/g, "");
    const name = excel && i % 3 === 0 ? `"${m.name}"` : m.name;
    return [name, bot.wallets.address(m.name), amount, CSV_FREQ[m.freq], daysAgo(m.back ?? 0)].join(",");
  });
  if (excel && rows.length > 2) rows.splice(2, 0, "");
  return (excel ? "﻿" : "") + ["Name,Wallet address,Amount,How often,Start date", ...rows].join(nl) + nl;
}

/** The same people as a block copied out of a spreadsheet: tab-separated, header included. */
function toTsv(bot: Bot, people: M[]): string {
  return ["Name\tWallet address\tAmount\tHow often\tStart date", ...people.map((m) => [m.name, bot.wallets.address(m.name), m.amount, CSV_FREQ[m.freq], daysAgo(m.back ?? 0)].join("\t"))].join("\n");
}

/** Throwaway wallets: real ones (ADA for fees) for people who sign; address-only for the rest. */
async function wallets(bot: Bot, signers: string[], others: string[]) {
  for (const w of signers) await bot.wallets.make(w, w === "lead" ? 500 : 30);
  for (const w of others) if (!bot.wallets.all.has(w)) await bot.wallets.addressOnly(w);
}

/** Add funds with the app's own "What's ready now" pick (or a fixed amount when nothing is owed); returns the amount. */
async function fundReadyNow(bot: Bot, page: Page, owed: bigint): Promise<bigint> {
  const card = page.locator("#add-funds");
  if (owed > 0n) await card.locator(".picks button", { hasText: "What's ready now" }).click();
  else await card.getByRole("textbox", { name: /^Amount/ }).fill("100");
  const amount = units(await card.getByRole("textbox", { name: /^Amount/ }).inputValue());
  await bot.addFunds(await card.getByRole("textbox", { name: /^Amount/ }).inputValue());
  if (owed > 0n) await expect(page.getByText("Waiting for funds", { exact: true })).toHaveCount(0);
  return amount;
}

// ------------------------------------------------------------------ walk-through

test("teams walk-through: two payrolls, one from a 20-person CSV, a member on both collects from each", async ({ page, browser }) => {
  const bot = new Bot(page, "teams-walkthrough");
  const dev = devnetFile();
  await bot.start();

  const northwind: M[] = [
    { name: "Alex Rivera", amount: "1200", freq: "weekly", back: 8 },
    { name: "Sam Chen", amount: "2400", freq: "two-weekly", back: 20 },
  ];
  // Lakeside Café: 20 people from a spreadsheet. Alex is on it too; Maya signs in and collects.
  const lakeside: M[] = NAMES.slice(0, 19).map((name, i) => ({
    name,
    amount: ["650", "1,250.50", "980", "2400", "77.77"][i % 5],
    freq: (["weekly", "two-weekly", "monthly"] as Freq[])[i % 3],
    back: i % 4 === 3 ? null : [16, 31, 45, 9][i % 4],
  }));
  lakeside.splice(7, 0, { name: "Alex Rivera", amount: "400", freq: "two-weekly", back: 15 });
  const maya = lakeside.find((m) => m.name === "Maya Ortiz")!;
  const owedN = northwind.map(earned);
  const owedL = lakeside.map(earned);
  const alexL = earned(lakeside[7]);
  bot.save({ northwind, lakeside, expected: { northwind: owedN.map(String), lakeside: owedL.map(String) } });

  await bot.step("throwaway wallets (lead, Alex, Sam, Maya; 17 address-only), 300,000 test dollars to the lead", async () => {
    await wallets(bot, ["lead", "Alex Rivera", "Sam Chen", "Maya Ortiz"], lakeside.map((m) => m.name));
    await giveDollars(dev, bot.wallets.address("lead"), 300_000n);
  }, "not through the screens: a wallet app and a faucet do this for a real user");

  await bot.step("sign in as the lead; no New payroll button before the first payroll", async () => {
    await page.goto("/");
    await bot.connect("lead");
    await expect(page.getByTestId("new-payroll")).toHaveCount(0);
  });

  await bot.step("set up Northwind Studio by hand: Alex $1,200 weekly from 8 days ago, Sam $2,400 every two weeks from 20 days ago", async () => {
    await bot.setUp({ team: "Northwind Studio", approvers: ["lead"], members: northwind.map((m) => ({ name: m.name, wallet: m.name, amount: m.amount, freq: m.freq, start: daysAgo(m.back!) })) });
    await expect(page.getByTestId("team-name")).toHaveText("Northwind Studio");
    expect(await bot.tile("tile-owed")).toBe(usd(sum(owedN)));
  });

  await bot.step("+ New payroll; a refused import (bad address, bad amount, 31 rows) changes nothing and sends nothing", async () => {
    const before = bot.bridge.submits.length;
    await page.getByTestId("new-payroll").click();
    const card = page.locator("#set-up");
    await expect(card.getByRole("heading", { name: "New payroll" })).toBeVisible();
    await card.getByText("Import from a spreadsheet").click();
    const bad = ["name,wallet address,amount,how often,start date", `Typo Person,addr_test1qqq-typo,650,weekly,`, `Maya Ortiz,${bot.wallets.address("Maya Ortiz")},12x,weekly,`].join("\n");
    await card.getByRole("textbox", { name: "Paste rows" }).fill(bad);
    await card.getByRole("button", { name: "Import rows" }).click();
    const err = card.getByTestId("import").locator(".notice-error");
    await expect(err).toContainText("Nothing imported.");
    await expect(err).toContainText("Row 2 (Typo Person):");
    await expect(err).toContainText('Row 3 (Maya Ortiz): "12x" isn\'t an amount.');
    await wallets(bot, [], NAMES.slice(19, 30));
    await card.getByRole("textbox", { name: "Paste rows" }).fill(toCsv(bot, [...lakeside, ...NAMES.slice(19, 30).map((name) => ({ name, amount: "10", freq: "weekly" as Freq, back: null }))].slice(0, 31), false));
    await card.getByRole("button", { name: "Import rows" }).click();
    await expect(err).toContainText("That's 31 team members. A payroll holds at most 30: split them into two payrolls.");
    await expect(card.locator(".person-row")).toHaveCount(0);
    expect(bot.bridge.submits.length).toBe(before);
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("team-name")).toHaveText("Northwind Studio");
  });

  await bot.step("+ New payroll: Lakeside Café from a 20-person .csv file (Excel-style), created in one signature", async () => {
    const before = bot.bridge.submits.length;
    await bot.setUp({ team: "Lakeside Café", approvers: ["lead"], members: [], newPayroll: true, csv: { file: { name: "lakeside.csv", text: toCsv(bot, lakeside, true) }, expectAdded: 20 } });
    expect(bot.bridge.submits.slice(before).filter((s) => !s.held)).toHaveLength(1);
    await expect(page.locator("table.data tbody tr .member-name")).toHaveCount(20);
    expect(await bot.tile("tile-owed")).toBe(usd(sum(owedL)));
    await expect(bot.memberRow("Maya Ortiz")).toContainText("$1,250.50");
  });

  await bot.step("the Your payrolls bar names both teams (no addresses) and switches between them", async () => {
    await expect(bot.payrollNames()).toHaveText(["Lakeside Café", "Northwind Studio"]);
    await bot.pick("Northwind Studio");
    expect(await bot.tile("tile-owed")).toBe(usd(sum(owedN)));
    await expect(page.locator("table.data tbody tr .member-name")).toHaveCount(2);
    await bot.pick("Lakeside Café");
    expect(await bot.tile("tile-owed")).toBe(usd(sum(owedL)));
  });

  let fundL = 0n;
  let fundN = 0n;
  await bot.step("add funds to each with its own \"What's ready now\"", async () => {
    fundL = await fundReadyNow(bot, page, sum(owedL));
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fundL), { timeout: 30_000 });
    await bot.pick("Northwind Studio");
    fundN = await fundReadyNow(bot, page, sum(owedN));
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fundN), { timeout: 30_000 });
    await bot.pick("Lakeside Café");
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fundL), { timeout: 30_000 });
  });

  // Alex works in their own browser: it never saw the lead's team names (they live in the lead's browser only).
  const alexCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const alex = new Bot(await alexCtx.newPage(), "teams-walkthrough-alex");
  await alex.start();
  for (const [k, v] of bot.wallets.all) alex.wallets.all.set(k, v);
  const cardWith = async (ready: string) => {
    const cards = alex.page.getByTestId("pay-card");
    for (let i = 0; i < (await cards.count()); i++) if ((await cards.nth(i).locator(".ready strong").innerText()).trim() === ready) return cards.nth(i);
    throw new Error(`no payroll card with ${ready} ready`);
  };
  let northCard = "";
  let lakeCard = "";
  await alex.step(`Alex (on both), in their own browser: two payrolls, ${usd(owedN[0])} and ${usd(alexL)} ready, told apart without team names`, async () => {
    await alex.page.goto("/#pay");
    await alex.connect("Alex Rivera");
    await alex.tab("My pay");
    await expect(alex.page.getByTestId("pay-count")).toHaveText("You're on 2 payrolls. Collect from each one.");
    await expect(alex.page.getByTestId("pay-card")).toHaveCount(2);
    await expect(alex.page.getByTestId("pay-card").locator("h2")).toHaveText(["Your team's payroll", "Your team's payroll (2)"]);
    northCard = (await (await cardWith(usd(owedN[0]))).getAttribute("data-payroll"))!;
    lakeCard = (await (await cardWith(usd(alexL))).getAttribute("data-payroll"))!;
    expect(northCard).not.toBe(lakeCard);
  });

  await alex.step("Alex collects from the Northwind Studio payroll; the other payroll's pay is untouched", async () => {
    const card = await alex.collectFrom(northCard);
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
    await expect(card.getByTestId("tile-paid-me").locator(".tile-value")).toHaveText(usd(owedN[0]));
    await expect((await alex.payCard(lakeCard)).locator(".ready strong")).toHaveText(usd(alexL));
  });

  await alex.step("Alex collects from the Lakeside Café payroll", async () => {
    const card = await alex.collectFrom(lakeCard);
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
    await expect(card.getByTestId("tile-paid-me").locator(".tile-value")).toHaveText(usd(alexL));
    expect(alex.consoleErrors).toEqual([]);
    expect(alex.bridge.errors).toEqual([]);
  });
  await alexCtx.close();

  await bot.step(`Maya (CSV only) collects ${usd(earned(maya))} with the single-payroll screen`, async () => {
    await bot.connect("Maya Ortiz");
    const card = await bot.myPay();
    await expect(page.getByTestId("pay-card")).toHaveCount(1);
    await expect(card.locator(".ready strong")).toHaveText(usd(earned(maya)));
    await bot.collect();
    await expect(card.locator(".ready strong")).toHaveText("$0.00");
  });

  await bot.step("the lead's side: each payroll's paid to date and balance; the CSV export names both payrolls", async () => {
    await bot.connect("lead");
    await bot.tab("Payroll");
    const paidL = alexL + earned(maya);
    const feeL = protocolFee(alexL, FEE_BPS) + protocolFee(earned(maya), FEE_BPS);
    await bot.pick("Lakeside Café");
    await expect(page.getByTestId("tile-paid").locator(".tile-value")).toHaveText(usd(paidL), { timeout: 30_000 });
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fundL - paidL - feeL), { timeout: 30_000 });
    await bot.pick("Northwind Studio");
    await expect(page.getByTestId("tile-paid").locator(".tile-value")).toHaveText(usd(owedN[0]), { timeout: 30_000 });
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(fundN - owedN[0] - protocolFee(owedN[0], FEE_BPS)), { timeout: 30_000 });
    const csv = await bot.exportCsv();
    const rows = csv.trim().split(/\r?\n/).slice(1);
    expect(rows.filter((r) => r.includes("Collected pay"))).toHaveLength(3);
    expect(rows.some((r) => r.includes("Collected pay") && r.includes("Northwind Studio") && r.includes("Alex Rivera"))).toBe(true);
    expect(rows.some((r) => r.includes("Collected pay") && r.includes("Lakeside Café") && r.includes("Alex Rivera"))).toBe(true);
    expect(rows.filter((r) => r.includes("Added funds"))).toHaveLength(2);
    bot.save({ csv });
  });

  await bot.step("no console errors, no devnet errors", async () => {
    expect(bot.consoleErrors).toEqual([]);
    expect(bot.bridge.errors).toEqual([]);
  });
  bot.save();
});

// ------------------------------------------------------------------ varied runs

type Run = { id: number; payrolls: number; csvSize: number; via: "file" | "paste"; excel: boolean; sharedAt: number; typedToo: boolean };
function runs(): Run[] {
  const sizes = [1, 2, 5, 9, 13, 30, 3, 17, 24, 7, 11, 28];
  return sizes.map((csvSize, k) => ({
    id: k + 1,
    payrolls: k % 4 === 1 ? 3 : 2,
    csvSize,
    via: k % 2 === 0 ? "file" : "paste",
    excel: k % 3 !== 1,
    sharedAt: (k * 7) % csvSize,
    typedToo: k % 5 === 3,
  }));
}
function wanted(): Set<number> | null {
  const v = (process.env.BOT_TEAM_RUNS ?? "").trim();
  if (!v) return null;
  const s = new Set<number>();
  for (const part of v.split(",")) {
    const [a, b] = part.split("-").map(Number);
    for (let i = a; i <= (b || a); i++) s.add(i);
  }
  return s;
}

const only = wanted();
for (const r of runs()) {
  if (only && !only.has(r.id)) continue;
  const label = `teams run ${String(r.id).padStart(2, "0")}: ${r.payrolls} payrolls, CSV of ${r.csvSize} (${r.via}${r.excel ? ", Excel-style" : ""}), shared member at row ${r.sharedAt + 2}${r.typedToo ? ", typed rows too" : ""}`;
  test(label, async ({ page }) => {
    const bot = new Bot(page, `teams-run-${String(r.id).padStart(2, "0")}`);
    const dev = devnetFile();
    await bot.start();
    const shared = "Alex Rivera";
    // Payroll 1, typed: the shared member plus one more. Payrolls 2..n from CSV, each including the shared member.
    const p1: M[] = [
      { name: shared, amount: ["100", "0.37", "2,400"][r.id % 3], freq: (["weekly", "two-weekly", "monthly"] as Freq[])[r.id % 3], back: [9, 16, 31][r.id % 3] },
      { name: "Sam Chen", amount: "55.55", freq: "weekly", back: null },
    ];
    const csvTeams: M[][] = [];
    for (let t = 0; t < r.payrolls - 1; t++) {
      const size = t === 0 ? r.csvSize : Math.max(1, Math.min(4, r.csvSize));
      const offset = (r.id * 3 + t * 11) % NAMES.length;
      const others = Array.from({ length: NAMES.length }, (_, i) => NAMES[(offset + i) % NAMES.length]).filter((n) => n !== shared);
      const team: M[] = others.slice(0, size - 1).map((name, i) => ({
        name,
        amount: ["12.34", "999.99", "1,500", "87", "0.5"][(i + t + r.id) % 5],
        freq: (["weekly", "two-weekly", "monthly"] as Freq[])[(i + r.id) % 3],
        back: (i + t) % 3 === 0 ? null : [8, 20, 40, 75][(i + r.id) % 4],
      }));
      team.splice(Math.min(t === 0 ? r.sharedAt : 0, team.length), 0, { name: shared, amount: ["300", "45.10", "1,000"][(r.id + t) % 3], freq: (["two-weekly", "weekly", "monthly"] as Freq[])[(r.id + t) % 3], back: [15, 10, 33][(r.id + t) % 3] });
      csvTeams.push(team);
    }
    const teamNames = ["Northwind Studio", "Lakeside Café", "Harbor Supply"].slice(0, r.payrolls).map((n) => `${n} ${r.id}`);
    const owed1 = p1.map(earned);
    const owedC = csvTeams.map((t) => t.map(earned));
    bot.save({ run: r, p1, csvTeams });

    await bot.step("wallets and test dollars", async () => {
      await wallets(bot, ["lead", shared], [...p1, ...csvTeams.flat()].map((m) => m.name));
      const need = sum([...owed1, ...owedC.flat()]);
      await giveDollars(dev, bot.wallets.address("lead"), (need * 110n) / 100n / DOLLAR + 1_000n);
    });
    await bot.step("sign in as the lead", async () => {
      await page.goto("/");
      await bot.connect("lead");
    });
    await bot.step(`set up ${teamNames[0]} by hand`, async () => {
      await bot.setUp({ team: teamNames[0], approvers: ["lead"], members: p1.map((m) => ({ name: m.name, wallet: m.name, amount: m.amount, freq: m.freq, start: daysAgo(m.back ?? 0) })) });
      expect(await bot.tile("tile-owed")).toBe(usd(sum(owed1)));
    });
    for (const [t, team] of csvTeams.entries()) {
      await bot.step(`+ New payroll ${teamNames[t + 1]}: ${team.length} from CSV${r.typedToo && t === 0 ? " plus one typed" : ""}`, async () => {
        const text = toCsv(bot, team, r.excel);
        const typed = r.typedToo && t === 0 ? [{ name: "Typed Extra", wallet: "Typed Extra", amount: "10", freq: "weekly" as Freq, start: daysAgo(0) }] : [];
        if (typed.length) await bot.wallets.addressOnly("Typed Extra");
        await bot.setUp({
          team: teamNames[t + 1],
          approvers: ["lead"],
          members: typed,
          newPayroll: true,
          csv: r.via === "file" || t > 0 ? { file: { name: `team-${t}.csv`, text }, expectAdded: team.length } : { paste: toTsv(bot, team), expectAdded: team.length },
        });
        await expect(page.locator("table.data tbody tr .member-name")).toHaveCount(team.length + typed.length);
        expect(await bot.tile("tile-owed")).toBe(usd(sum(owedC[t])));
      });
    }
    const funded: bigint[] = [];
    await bot.step("add funds to every payroll with its own \"What's ready now\"", async () => {
      for (const [t, name] of teamNames.entries()) {
        await bot.pick(name);
        funded[t] = await fundReadyNow(bot, page, t === 0 ? sum(owed1) : sum(owedC[t - 1]));
      }
    });
    const sharedOwed = [owed1[0], ...csvTeams.map((team, t) => owedC[t][team.findIndex((m) => m.name === shared)])];
    await bot.step(`${shared} sees ${r.payrolls} payrolls and collects from each`, async () => {
      await bot.connect(shared);
      await bot.tab("My pay");
      await expect(page.getByTestId("pay-card")).toHaveCount(r.payrolls);
      for (const [t, name] of teamNames.entries()) await expect((await bot.payCard(name)).locator(".ready strong")).toHaveText(usd(sharedOwed[t]));
      // Collect in reverse order, so the last payroll set up goes first.
      for (const [t, name] of [...teamNames.entries()].reverse()) {
        if (sharedOwed[t] === 0n) continue;
        const card = await bot.collectFrom(name);
        await expect(card.locator(".ready strong")).toHaveText("$0.00");
      }
      for (const [t, name] of teamNames.entries()) await expect((await bot.payCard(name)).getByTestId("tile-paid-me").locator(".tile-value")).toHaveText(usd(sharedOwed[t]));
    });
    await bot.step("the lead's side: each payroll paid and balance match", async () => {
      await bot.connect("lead");
      await bot.tab("Payroll");
      for (const [t, name] of teamNames.entries()) {
        await bot.pick(name);
        await expect(page.getByTestId("tile-paid").locator(".tile-value")).toHaveText(usd(sharedOwed[t]), { timeout: 30_000 });
        await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText(usd(funded[t] - sharedOwed[t] - protocolFee(sharedOwed[t], FEE_BPS)), { timeout: 30_000 });
      }
    });
    await bot.step("no console errors, no devnet errors", async () => {
      expect(bot.consoleErrors).toEqual([]);
      expect(bot.bridge.errors).toEqual([]);
    });
    bot.save({ run: r, sharedOwed: sharedOwed.map(String), funded: funded.map(String) });
  });
}

// ------------------------------------------------------------------ chaos

const sent = (bot: Bot, from: number) => bot.bridge.submits.slice(from).filter((s) => !s.held);

/** A lead with two funded payrolls; Alex is on both with pay ready ($100 weekly from 8 days ago on each). */
async function twoPayrolls(page: Page, run: string) {
  const bot = new Bot(page, run);
  await bot.start();
  await bot.step("lead with two funded payrolls, Alex on both ($100 ready on each)", async () => {
    await wallets(bot, ["lead", "Alex Rivera"], ["Sam Chen"]);
    await giveDollars(devnetFile(), bot.wallets.address("lead"), 3_000n);
    await page.goto("/");
    await bot.connect("lead");
    await bot.setUp({ team: `North ${run}`, approvers: ["lead"], members: [{ name: "Alex Rivera", wallet: "Alex Rivera", amount: "100", freq: "weekly", start: daysAgo(8) }] });
    await bot.addFunds("1000");
    const csv = `name,wallet address,amount,how often,start date\nSam Chen,${bot.wallets.address("Sam Chen")},50,weekly,\nAlex Rivera,${bot.wallets.address("Alex Rivera")},100,weekly,${daysAgo(8)}\n`;
    await bot.setUp({ team: `Lake ${run}`, approvers: ["lead"], members: [], newPayroll: true, csv: { paste: csv, expectAdded: 2 } });
    await bot.addFunds("1000");
  });
  return bot;
}

test("teams chaos: double-click Create payroll on a second payroll sends one", async ({ page }) => {
  const bot = new Bot(page, "teams-chaos-double-create");
  await bot.start();
  await bot.step("lead with one payroll; + New payroll, double-click Create payroll", async () => {
    await wallets(bot, ["lead"], ["Sam Chen"]);
    await page.goto("/");
    await bot.connect("lead");
    await bot.setUp({ team: "First", approvers: ["lead"], members: [] });
    await page.getByTestId("new-payroll").click();
    const card = page.locator("#set-up");
    await card.getByRole("textbox", { name: /^Team name/ }).fill("Second");
    await card.getByText(/US dollars/).first().click();
    await bot.importCsv({ paste: `Sam Chen\t${bot.wallets.address("Sam Chen")}\t50\tweekly\t`, expectAdded: 1 });
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: "Create payroll" }).dblclick();
    await bot.settle(card);
    await expect(bot.openPayroll()).toHaveAttribute("data-payroll", "Second", { timeout: 30_000 });
    expect(sent(bot, before)).toHaveLength(1);
    await expect(page.getByTestId("payroll-card")).toHaveCount(2);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("teams chaos: double-click Collect on one of two payrolls collects once; the other Collect waits", async ({ page }) => {
  const bot = await twoPayrolls(page, "teams-chaos-double-collect");
  await bot.step("Alex double-clicks Collect from the first payroll", async () => {
    await bot.connect("Alex Rivera");
    const north = await bot.payCard("North teams-chaos-double-collect");
    const lake = await bot.payCard("Lake teams-chaos-double-collect");
    const before = bot.bridge.submits.length;
    await north.getByRole("button", { name: /^Collect from/ }).dblclick();
    // While it confirms, the other payroll's Collect is off too (one wallet, one payment at a time).
    await expect(lake.getByRole("button", { name: /Confirming on chain…|Check your wallet…|Checking the network…/ })).toBeDisabled({ timeout: 15_000 });
    await bot.settle(north);
    expect(sent(bot, before)).toHaveLength(1);
    await expect(north.locator(".ready strong")).toHaveText("$0.00");
    await expect(lake.locator(".ready strong")).toHaveText("$100.00");
    await expect(lake.getByRole("button", { name: /^Collect from/ })).toBeEnabled();
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("teams chaos: switching payrolls in the header while a payment confirms", async ({ page }) => {
  const bot = await twoPayrolls(page, "teams-chaos-switch-payroll");
  await bot.step("Add funds ($40) to Lake, switch to North during the confirm: North's money buttons stay off; one payment, to Lake", async () => {
    const card = page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill("40");
    const before = bot.bridge.submits.length;
    await card.getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ }).click();
    await expect(page.getByRole("button", { name: "Confirming on chain…", exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await bot.pick("North teams-chaos-switch-payroll");
    await expect(page.locator("#add-funds").getByRole("button", { name: /Confirming on chain…|Checking the network…/ })).toBeDisabled();
    await expect(page.locator("#add-funds").getByRole("button", { name: /^Add (funds|pdUSD|tUSDM|USDM|USDCx|tADA)$/ })).toBeEnabled({ timeout: 90_000 });
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,000.00", { timeout: 30_000 });
    await bot.pick("Lake teams-chaos-switch-payroll");
    await expect(page.getByTestId("tile-balance").locator(".tile-value")).toHaveText("$1,040.00", { timeout: 30_000 });
    expect(sent(bot, before)).toHaveLength(1);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("teams chaos: the wallet switches accounts before collecting from the second payroll", async ({ page }) => {
  const bot = await twoPayrolls(page, "teams-chaos-account");
  await bot.step("Alex's screen is open; the wallet now signs as the lead; Collect is refused plainly, nothing sent", async () => {
    await bot.connect("Alex Rivera");
    const lake = await bot.payCard("Lake teams-chaos-account");
    bot.wallets.use("lead");
    const before = bot.bridge.submits.length;
    await lake.getByRole("button", { name: /^Collect from/ }).click();
    await expect(lake.locator(".notice-error")).toContainText(/switched accounts/i, { timeout: 30_000 });
    expect(sent(bot, before)).toHaveLength(0);
  });
  expect(bot.consoleErrors).toEqual([]);
});

test("teams chaos: someone listed before you is removed in another browser while your My pay is open", async ({ page, browser }) => {
  const bot = new Bot(page, "teams-chaos-shifted");
  await bot.start();
  // The lead works in a separate browser profile: no shared storage, so Alex's screen really is stale.
  const leadCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const lead = new Bot(await leadCtx.newPage(), "teams-chaos-shifted-lead");
  await lead.start();
  // The same approver on a third computer: that page stays as old as it is.
  const oldCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const old = new Bot(await oldCtx.newPage(), "teams-chaos-shifted-old");
  await old.start();
  await bot.step("Jordan (from today) then Alex ($100 ready) and Maya on one payroll, funded; Alex's My pay open", async () => {
    await wallets(bot, ["lead", "Alex Rivera"], ["Jordan Lee", "Maya Ortiz"]);
    for (const [k, v] of bot.wallets.all) for (const b of [lead, old]) b.wallets.all.set(k, v);
    await giveDollars(devnetFile(), bot.wallets.address("lead"), 1_000n);
    await lead.page.goto("/");
    await lead.connect("lead");
    await lead.setUp({ team: "Shifted", approvers: ["lead"], members: [
      { name: "Jordan Lee", wallet: "Jordan Lee", amount: "10", freq: "weekly", start: daysAgo(0) },
      { name: "Alex Rivera", wallet: "Alex Rivera", amount: "100", freq: "weekly", start: daysAgo(8) },
      { name: "Maya Ortiz", wallet: "Maya Ortiz", amount: "50", freq: "weekly", start: daysAgo(1) },
    ] });
    await lead.addFunds("500");
    await lead.stopPay("Jordan Lee");
    await old.page.goto("/");
    await old.connect("lead");
    await old.page.getByTestId("payroll-card").first().click(); // it wasn't created in this browser: no names there
    await expect(old.page.locator(".member-name")).toHaveCount(3, { timeout: 30_000 });
    await page.goto("/");
    await bot.connect("Alex Rivera");
    await expect((await bot.myPay()).locator(".ready strong")).toHaveText("$100.00");
  });
  await bot.step("the lead removes Jordan (Alex moves up the list); Alex, on the old screen, collects $100", async () => {
    // Remove shows once the stop (the stop tx's upper bound, 2 minutes out) is 30 s old and Jordan is owed nothing.
    await expect(async () => {
      await lead.page.reload();
      await lead.connect("lead");
      await expect((await lead.manage("Jordan Lee")).getByRole("button", { name: "Remove" })).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 240_000, intervals: [15_000] });
    await (await lead.manage("Jordan Lee")).getByRole("button", { name: "Remove" }).click();
    await lead.settle(lead.page.locator("table.data"));
    await expect(lead.memberRow("Jordan Lee")).toHaveCount(0, { timeout: 30_000 });
    const card = page.locator("section.card", { has: page.getByRole("heading", { name: "My pay" }) });
    await card.getByRole("button", { name: "Collect my pay" }).click();
    await bot.settle(card);
    await expect(card.locator(".notice-ok")).toContainText("Paid.");
    await expect(card.getByTestId("tile-paid-me").locator(".tile-value")).toHaveText("$100.00");
  });
  await bot.step("the approver's old page still lists Jordan first; Stop pay on Alex's row there stops Alex, not Maya", async () => {
    await expect(old.page.locator(".member-name")).toHaveCount(3);
    const alex = old.page.locator("table.data tr", { has: old.page.locator(`[title="${bot.wallets.address("Alex Rivera")}"]`) });
    await alex.getByRole("button", { name: /^Manage/ }).click();
    await old.page.getByTestId("manage-panel").getByRole("button", { name: "Stop pay" }).click();
    await old.settle(old.page.locator("table.data"));
    await expect(old.page.locator("table.data .notice-ok")).toContainText("Pay stopped for");
    await expect(alex.locator(".chip")).toHaveText(/Pay stopped|Stopping/, { timeout: 30_000 });
    await lead.page.reload();
    await lead.connect("lead");
    await expect(lead.memberRow("Alex Rivera").locator(".chip")).toHaveText(/Pay stopped|Stopping/, { timeout: 30_000 });
    await expect(lead.memberRow("Maya Ortiz").locator(".chip")).toHaveText("Active");
  });
  expect(bot.consoleErrors).toEqual([]);
  expect(lead.consoleErrors).toEqual([]);
  expect(old.consoleErrors).toEqual([]);
  await leadCtx.close();
  await oldCtx.close();
});
