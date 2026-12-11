// Screenshots of the BUILT app (dist/) in headless Chromium, at 1440 and 390
// wide. Chain and faucet calls are answered in the page, so no provider key is
// used and nothing is sent; the stub wallet reads and refuses to sign.
//
//   npm run build && node scripts/screenshots.mjs <outDir> [prefix] [only]
//
// `only` is a comma list of shot names (e.g. payroll-demo). Never opens a
// visible window.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { chromium } from "@playwright/test";
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

const outDir = resolve(process.argv[2] ?? "screenshots");
const prefix = process.argv[3] ?? "";
const only = process.argv[4]?.split(",");
const PORT = 4181;
const BASE = `http://127.0.0.1:${PORT}`;
mkdirSync(outDir, { recursive: true });

const STUB_UTXO = {
  tx_hash: "cc".repeat(32), tx_index: 0, output_index: 0, amount: [{ unit: "lovelace", quantity: "1000000000" }],
  block: "00".repeat(32), data_hash: null, inline_datum: null, reference_script_hash: null,
};

function stubWallet() {
  const hex = "60" + "1f".repeat(28);
  const api = {
    getNetworkId: async () => 0, getUtxos: async () => [], getCollateral: async () => [], getBalance: async () => "1a3b9aca00",
    getUsedAddresses: async () => [hex], getUnusedAddresses: async () => [], getChangeAddress: async () => hex,
    getRewardAddresses: async () => [], getExtensions: async () => [],
    signTx: async () => Promise.reject({ code: 2, info: "user declined" }),
    signData: async () => Promise.reject({ code: 2, info: "user declined" }),
    submitTx: async () => Promise.reject({ code: 2, info: "user declined" }),
    experimental: { getCollateral: async () => [] },
  };
  window.cardano = { stub: { name: "Lace", icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E", apiVersion: "0.1.0", enable: async () => api, isEnabled: async () => true } };
}

// A made-up 20-person team for the import shots: valid test-network addresses, nobody real.
const NAMES = ["Jordan Lee", "Maya Ortiz", "Diego Alvarez", "Hana Kim", "Omar Haddad", "Lena Fischer", "Tomás Silva", "Aisha Bello", "Ravi Menon", "Chloe Martin",
  "Kofi Mensah", "Ines Duarte", "Noah Becker", "Yuki Tanaka", "Sara Lindqvist", "Mateo Rossi", "Zara Patel", "Ethan Brooks", "Lucía Romero", "Felix Wagner"];
const FREQ = ["weekly", "every two weeks", "monthly"];
const isoDaysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const demoCsv = (bad = false) =>
  ["name,wallet address,amount,how often,start date",
    ...NAMES.map((n, i) => {
      const address = serializeAddressObj(pubKeyAddress((i + 1).toString(16).padStart(56, "0")), 0);
      if (bad && i === 3) return `${n},addr_test1qqq-typo,650,weekly,${isoDaysAgo(0)}`;
      if (bad && i === 7) return `${n},${address},12x,weekly,${isoDaysAgo(0)}`;
      if (bad && i === 11) return `${n},${serializeAddressObj(pubKeyAddress((2).toString(16).padStart(56, "0")), 0)},900,monthly,${isoDaysAgo(0)}`;
      return `"${n}",${address},"${(600 + i * 85).toLocaleString("en-US")}",${FREQ[i % 3]},${isoDaysAgo(i % 4 === 0 ? 10 : 0)}`;
    })].join("\n");
async function importCsv(page, bad) {
  await page.getByTestId("new-payroll").click();
  await page.locator("#set-up").getByRole("textbox", { name: /^Team name/ }).fill("Lakeside Café");
  await page.getByText("Import from a spreadsheet").click();
  await page.getByRole("textbox", { name: "Paste rows" }).fill(demoCsv(bad));
  await page.getByRole("button", { name: "Import rows" }).click();
}

const SHOTS = [
  { name: "payroll-demo", url: "/?demo#payroll" },
  { name: "payroll-demo-team2", url: "/?demo#payroll", act: (p) => p.getByTestId("payroll-picker").selectOption({ label: "Lakeside Café" }) },
  { name: "payroll-demo-one-team", url: "/?demo&team=1#payroll" },
  { name: "new-payroll-csv", url: "/?demo#payroll", act: (p) => importCsv(p, false) },
  { name: "new-payroll-csv-errors", url: "/?demo#payroll", act: (p) => importCsv(p, true) },
  { name: "mypay-demo", url: "/?demo#pay" },
  { name: "history-demo", url: "/?demo#history" },
  { name: "payroll-signed-out", url: "/#payroll" },
  { name: "payroll-signed-in-new", url: "/#payroll", wallet: true },
  { name: "mypay-not-on-payroll", url: "/#pay", wallet: true },
  { name: "history-empty", url: "/#history" },
];

const server = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"], {
  env: { ...process.env, PAYDAY_FAUCET: "off" },
  stdio: ["ignore", "pipe", "pipe"],
});
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch({ headless: true });
  for (const width of [1440, 390]) {
    for (const s of SHOTS) {
      if (only && !only.includes(s.name)) continue;
      const page = await browser.newPage({ viewport: { width, height: width > 600 ? 900 : 844 }, deviceScaleFactor: width > 600 ? 1 : 2 });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.route("**/chain/**", (r) => {
        const path = new URL(r.request().url()).pathname;
        if (path === "/chain/genesis") return r.fulfill({ json: { network_magic: 1 } });
        const m = path.match(/^\/chain\/addresses\/(addr_test1v[^/]+)\/utxos$/);
        if (m && new URL(r.request().url()).searchParams.get("page") === "1") return r.fulfill({ json: [{ ...STUB_UTXO, address: m[1] }] });
        return r.fulfill({ json: [] });
      });
      await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
      if (s.wallet) await page.addInitScript(stubWallet);
      await page.goto(BASE + s.url);
      if (s.act) {
        await page.waitForTimeout(500);
        await s.act(page);
      }
      if (s.wallet) {
        await page.getByRole("button", { name: "Lace" }).first().click();
        await page.waitForTimeout(800);
      }
      await page.waitForTimeout(700);
      const file = join(outDir, `${prefix}${s.name}-${width}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(`${file}${errors.length ? `  ERRORS: ${errors.join(" | ")}` : ""}`);
      await page.close();
    }
  }
  await browser.close();
} finally {
  server.kill();
}
