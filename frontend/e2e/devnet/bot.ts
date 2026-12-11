// The bot: drives the built app through its real buttons, as a person would,
// with the devnet bridge and stand-in wallet from ./devnet. Every step is
// timed, records the transactions it sent, and leaves a screenshot.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page } from "@playwright/test";

import { Bridge, provider, Wallets, type DevnetFile } from "./devnet";

export type StepLog = { n: number; name: string; ok: boolean; ms: number; txs: string[]; note?: string; error?: string };
export type Freq = "weekly" | "two-weekly" | "monthly";
export const FREQ_LABEL: Record<Freq, string> = { weekly: "Weekly", "two-weekly": "Every two weeks", monthly: "Monthly" };
const BUSY = /Confirming on chain…|Check your wallet…|Checking the network…/;
const SETTLE_MS = 90_000;

/** Today minus n days, as the date field takes it (local time, like the app). */
export function daysAgo(n: number): string {
  const d = new Date(Date.now() - n * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "$1,234.56" → 1234.56 (or null). */
export const dollars = (text: string | null) => {
  const m = (text ?? "").replace(/,/g, "").match(/-?\$(-?[0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : null;
};

export function devnetFile(): DevnetFile {
  return JSON.parse(process.env.BOT_DEVNET!);
}

export class Bot {
  readonly steps: StepLog[] = [];
  readonly consoleErrors: string[] = [];
  readonly bridge = new Bridge();
  readonly wallets = new Wallets(provider());
  private shot = 0;
  readonly dir: string;

  constructor(readonly page: Page, readonly run: string) {
    this.dir = resolve(dirname(fileURLToPath(import.meta.url)), "../../test-results-devnet/bot", run);
    mkdirSync(this.dir, { recursive: true });
    page.on("pageerror", (e) => this.consoleErrors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/^Failed to load resource: .* 404/.test(m.text())) this.consoleErrors.push(`console.error: ${m.text()}`);
    });
  }

  async start() {
    await this.bridge.attach(this.page);
    await this.wallets.attach(this.page);
  }

  /** One logged step: time, transactions sent during it, a screenshot, and pass/fail. */
  async step<T>(name: string, fn: () => Promise<T>, note?: string): Promise<T> {
    const n = this.steps.length + 1;
    const before = this.bridge.submits.length;
    const t0 = Date.now();
    const log: StepLog = { n, name, ok: false, ms: 0, txs: [], note };
    this.steps.push(log);
    try {
      const out = await fn();
      log.ok = true;
      return out;
    } catch (e) {
      log.error = String((e as Error)?.message ?? e).split("\n").slice(0, 6).join(" ").slice(0, 600);
      throw e;
    } finally {
      log.ms = Date.now() - t0;
      log.txs = this.bridge.submits.slice(before).map((s) => s.txHash + (s.held ? " (held, never sent)" : s.status >= 400 ? ` (refused ${s.status})` : ""));
      await this.page.screenshot({ path: resolve(this.dir, `${String(++this.shot).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 50)}.png`), fullPage: true }).catch(() => undefined);
      this.save();
    }
  }

  save(extra: Record<string, unknown> = {}) {
    writeFileSync(resolve(this.dir, "log.json"), JSON.stringify({ run: this.run, steps: this.steps, consoleErrors: this.consoleErrors, bridgeErrors: this.bridge.errors, submits: this.bridge.submits, ...extra }, null, 1));
  }

  // ---------------------------------------------------------------- navigation

  async tab(name: "Payroll" | "My pay" | "Payment history") {
    await this.page.getByRole("tab", { name }).click();
  }

  /** Connect as one of the bot's wallets (disconnecting whoever was connected). */
  async connect(who: string) {
    const p = this.page;
    this.wallets.use(who);
    const disconnect = p.getByRole("button", { name: "Disconnect" });
    if (await disconnect.count()) await disconnect.click();
    await p.getByRole("button", { name: "Test wallet" }).click();
    await expect(p.getByText("Signed in with your wallet")).toBeVisible({ timeout: 30_000 });
    const short = `${this.wallets.address(who).slice(0, 12)}…${this.wallets.address(who).slice(-4)}`;
    await expect(p.getByTestId("header-address")).toHaveText(short);
  }

  /** Wait until no money button is busy, then return the notices in `where`. */
  async settle(where: Locator, timeout = SETTLE_MS) {
    const p = this.page;
    // The busy label shows at once on click; give it a moment, then wait for it to go.
    await expect(p.getByRole("button", { name: BUSY }).first()).toBeVisible({ timeout: 5_000 }).catch(() => undefined);
    await expect(p.getByRole("button", { name: BUSY })).toHaveCount(0, { timeout });
    const err = where.locator(".notice-error");
    if (await err.count()) throw new Error(`the app said: ${(await err.first().innerText()).trim()}`);
  }

  // ---------------------------------------------------------------- team side

  async setUp(o: { team: string; approvers: string[]; members: { name: string; wallet: string; amount: string; freq: Freq; start: string }[] }) {
    const p = this.page;
    await this.tab("Payroll");
    const card = p.locator("#set-up");
    await expect(card.getByRole("heading", { name: "Set up payroll" })).toBeVisible();
    await card.getByRole("textbox", { name: /^Team name/ }).fill(o.team);
    await card.getByText(/US dollars/).first().click();
    await card.getByRole("textbox", { name: /^Approvers/ }).fill(o.approvers.map((w) => this.wallets.address(w)).join("\n"));
    for (const m of o.members) {
      await card.getByRole("button", { name: "+ Add a team member" }).click();
      const row = card.locator(".person-row").last();
      await row.getByRole("textbox", { name: /^Name/ }).fill(m.name);
      await row.getByRole("textbox", { name: /^Their wallet address/ }).fill(this.wallets.address(m.wallet));
      await row.getByRole("textbox", { name: /^Pay each payday/ }).fill(m.amount);
      const date = row.getByRole("textbox", { name: "Start date", exact: true });
      await date.fill(m.start);
      await date.blur();
      await row.getByText(FREQ_LABEL[m.freq], { exact: true }).click();
    }
    await card.getByRole("button", { name: "Create payroll" }).click();
    await this.settle(card);
    await expect(p.getByTestId("tile-balance")).toBeVisible({ timeout: 60_000 });
  }

  async addMember(m: { name: string; wallet?: string; address?: string; amount: string; freq: Freq; start?: string }) {
    const card = this.page.locator("#add-member");
    await card.getByRole("textbox", { name: /^Name/ }).fill(m.name);
    await card.getByRole("textbox", { name: /^Their wallet address/ }).fill(m.address ?? this.wallets.address(m.wallet!));
    await card.getByRole("textbox", { name: /^Pay each payday/ }).fill(m.amount);
    if (m.start) {
      await card.getByRole("textbox", { name: "Start date", exact: true }).fill(m.start);
      await card.getByRole("textbox", { name: "Start date", exact: true }).blur();
    }
    await card.getByText(FREQ_LABEL[m.freq], { exact: true }).click();
    return card;
  }

  async submitAddMember() {
    const card = this.page.locator("#add-member");
    await card.getByRole("button", { name: /^Add / }).click();
    await this.settle(card);
    await expect(card.locator(".notice-ok")).toContainText("Added.");
  }

  async addFunds(amount: string) {
    const card = this.page.locator("#add-funds");
    await card.getByRole("textbox", { name: /^Amount/ }).fill(amount);
    await card.getByRole("button", { name: "Add funds" }).click();
    await this.settle(card);
    await expect(card.locator(".notice-ok")).toContainText("Funds added.");
  }

  memberRow(name: string) {
    return this.page.locator("table.data tr", { has: this.page.locator(".member-name", { hasText: name }) });
  }

  async stopPay(name: string) {
    const row = this.memberRow(name);
    await row.getByRole("button", { name: "Stop pay" }).click();
    await this.settle(this.page.locator("table.data"));
    await expect(this.page.locator("table.data .notice-ok").first()).toContainText(`Pay stopped for ${name}.`);
  }

  async tile(id: "tile-balance" | "tile-owed" | "tile-paid" | "tile-next") {
    return (await this.page.getByTestId(id).locator(".tile-value").innerText()).trim();
  }

  // ---------------------------------------------------------------- member side

  async myPay() {
    await this.tab("My pay");
    const card = this.page.locator("section.card", { has: this.page.getByRole("heading", { name: "My pay" }) });
    await expect(card.locator(".ready strong").or(card.getByTestId("not-on-payroll"))).toBeVisible({ timeout: 60_000 });
    return card;
  }

  async collect() {
    const card = await this.myPay();
    await card.getByRole("button", { name: "Collect my pay" }).click();
    await this.settle(card);
    await expect(card.locator(".notice-ok")).toContainText("Paid.");
    return card;
  }

  // ---------------------------------------------------------------- records

  async exportCsv(): Promise<string> {
    await this.tab("Payment history");
    await expect(this.page.locator("table.data tbody tr").first()).toBeVisible({ timeout: 60_000 });
    const [dl] = await Promise.all([this.page.waitForEvent("download"), this.page.getByRole("button", { name: "Export CSV" }).click()]);
    return readFileSync((await dl.path())!, "utf8");
  }
}
