// The redesign's layout, checked at a laptop (1440) and a phone (390) width on
// every screen: no console errors, no sideways scroll, nothing spilling out of
// its tile, cell, chip or button, and no word broken in the middle (wallet
// addresses and other code-style text may break; they're excluded).
import { expect, test, type Page } from "@playwright/test";

import { answerServer, collectErrors, stubWallet } from "./stubs";

type Problem = string;

async function layoutProblems(page: Page): Promise<Problem[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${doc.scrollWidth} > ${window.innerWidth}`);
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
    for (const el of document.querySelectorAll<HTMLElement>(".tile, .tile-value, td, th, .btn, .chip, .badge, .strip, .card, .todo, .team, .tab, .pcard, .pbar")) {
      if (!el.getClientRects().length) continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`overflows its box (${el.scrollWidth} > ${el.clientWidth}): ${name(el)}`);
    }
    // Words broken across lines: each word's range should sit on one line.
    const skip = (el: Element | null) => !!el?.closest(".mono, .addr-chip, .member-addr, .copy-row, textarea, input, select, script, style, svg");
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? "";
      if (!text.trim() || skip(n.parentElement)) continue;
      const re = /\S+/g;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        if (/[-/…·,]/.test(m[0]) || m[0].length < 3) continue; // a browser may break after a hyphen or slash
        const r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        const tops = new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)));
        if (tops.size > 1) out.push(`word broken mid-word: "${m[0]}" in ${name(n.parentElement!)}`);
      }
    }
    return out;
  });
}

const SCREENS: { id: string; url: string; wallet?: boolean; ready: (p: Page) => Promise<void> }[] = [
  { id: "payroll (example)", url: "/?demo#payroll", ready: (p) => expect(p.getByRole("heading", { name: "Upcoming" })).toBeVisible() },
  { id: "payroll (example, one team)", url: "/?demo&team=1#payroll", ready: (p) => expect(p.getByTestId("team-name")).toHaveText("Northwind Studio") },
  { id: "my pay (example, two payrolls)", url: "/?demo#pay", ready: (p) => expect(p.getByRole("button", { name: "Collect from Lakeside Café" })).toBeVisible() },
  {
    id: "new payroll with a refused import (example)",
    url: "/?demo#payroll",
    ready: async (p) => {
      await p.getByTestId("new-payroll").click();
      await p.getByText("Import from a spreadsheet").click();
      await p.getByRole("textbox", { name: "Paste rows" }).fill("name,wallet address,amount,how often,start date\nAlex Rivera,addr_test1qqq-typo,1200,weekly,\nSam Chen,addr_test1qqq-typo2,12x,fortnightly,");
      await p.getByRole("button", { name: "Import rows" }).click();
      await expect(p.getByText("Nothing imported.")).toBeVisible();
    },
  },
  {
    id: "payroll (example, Manage open)",
    url: "/?demo#payroll",
    ready: async (p) => {
      await p.getByRole("button", { name: "Manage Alex Rivera" }).click();
      await expect(p.getByRole("region", { name: "Manage Alex Rivera" })).toBeVisible();
    },
  },
  { id: "history (example)", url: "/?demo#history", ready: (p) => expect(p.getByText("Alex Rivera").first()).toBeVisible() },
  { id: "payroll (signed out)", url: "/#payroll", ready: (p) => expect(p.getByRole("heading", { name: "Set up payroll" })).toBeVisible() },
  { id: "history (empty)", url: "/#history", ready: (p) => expect(p.getByText("No payments yet.")).toBeVisible() },
  { id: "payroll (signed in, new)", url: "/#payroll", wallet: true, ready: (p) => expect(p.getByTestId("approver-preview")).toBeVisible() },
  { id: "my pay (not on a payroll)", url: "/#pay", wallet: true, ready: (p) => expect(p.getByTestId("not-on-payroll")).toBeVisible() },
];

// 768: on 12-12 the team and history tables ran 90px and 67px off a 768px screen (tables stacked only to 700px).
for (const width of [1440, 768, 390]) {
  for (const s of SCREENS) {
    test(`layout at ${width}: ${s.id}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
      const errors = collectErrors(page);
      await answerServer(page);
      if (s.wallet) await page.addInitScript(stubWallet);
      await page.goto(s.url);
      if (s.wallet) await page.getByRole("button", { name: "Stub wallet" }).click();
      await s.ready(page);
      // The date picker open too, where there is one.
      const cal = page.getByRole("button", { name: /calendar/i }).first();
      if (await cal.count()) {
        await cal.click();
        expect(await layoutProblems(page)).toEqual([]);
        await page.keyboard.press("Escape");
      }
      expect(await layoutProblems(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}
